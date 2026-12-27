import {
  AcceptanceCriterionIdSchema,
  RequirementsProposalSchema,
  TaskIdSchema,
  ValidationError,
  isAgentForgeError,
  isImplementationState,
} from '@agentforge/contract';
import { type Db, getDb, parseJsonColumn, resolveDbPath } from '@agentforge/db';
import {
  claimCiCompletion,
  completeTask,
  createGitTestGate,
  releaseTask,
  getHeadArtifact,
  getTask,
  listTasks,
  nextAvailableTask,
  requireSpecById,
  startTask,
  tasksWithMissingDependencies,
  type Actor,
  type TestGate,
} from '@agentforge/orchestrator';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { z } from 'zod';
import { CURRENT_SPEC_FILE, requireSpecId } from './spec-context.ts';

/**
 * The implementation-phase MCP server.
 *
 * This is the only interface the implementing agent has to the orchestrator. Every tool
 * goes through orchestrator functions rather than touching the database, so the state
 * machine's guards apply to an agent exactly as they apply to the web API — the agent
 * cannot start a task out of order, cannot complete one it never started, and cannot
 * complete one without saying what it did.
 *
 * The agent is given what it needs and nothing more: no tool here can approve an
 * artifact, change a spec's stage directly, or write to any table.
 */

/** The implementing agent, as recorded in the audit log. */
const AGENT: Actor = { id: 'claude-code', type: 'agent' };

/** Wraps a handler so a thrown taxonomy error becomes a readable tool error. */
function toolResult(body: unknown): CallToolResult {
  return { content: [{ type: 'text', text: JSON.stringify(body, null, 2) }] };
}

function errorResult(error: unknown): CallToolResult {
  const message = isAgentForgeError(error)
    ? `${error.code}: ${error.message}`
    : error instanceof Error
      ? error.message
      : 'an unexpected error occurred';

  // `isError` tells the client this is a failure rather than a result, so the agent
  // sees the refusal instead of treating the text as data.
  return { content: [{ type: 'text', text: message }], isError: true };
}

function run(handler: () => unknown): CallToolResult {
  try {
    return toolResult(handler());
  } catch (error) {
    return errorResult(error);
  }
}

export interface ServerOptions {
  /** Injected by tests; defaults to the process-wide connection. */
  readonly db?: Db;
  /** Injected by tests; defaults to the resolved session spec. */
  readonly specId?: string;
  /**
   * The implementing repository. Defaults to the process's working directory, which is
   * right for stdio, where Claude Code starts the server inside the repository. `null`
   * means no repository is bound (a remote session the server cannot run tests for): the
   * read tools still work, no start commit is recorded, and `complete_task` is refused.
   */
  readonly cwd?: string | null;
  /** Injected by tests; defaults to a git-backed gate over the session's repository. */
  readonly gate?: TestGate;
  /**
   * `ci`: this server never runs a test command. A spec linked to a GitHub repository
   * records a claim for that repository's CI to verify; an unlinked spec cannot complete a
   * task here. Defaults to `SDD_GATE`; anything but `ci` is `local`.
   */
  readonly gateMode?: 'local' | 'ci';
}

/** `${FOO}` that nothing expanded is treated as unset, as everywhere else. */
function envSetting(name: string): string | undefined {
  const value = process.env[name]?.trim();
  if (value === undefined || value.length === 0) return undefined;
  return /^\${[A-Za-z_][A-Za-z0-9_]*}$/.test(value) ? undefined : value;
}

/**
 * The real gate for this session.
 *
 * The test command is the developer's configuration, never the agent's: `SDD_TEST_COMMAND`,
 * defaulting to `npm test`. The session pin and the database (with its WAL and journal
 * files) are excluded from the clean-tree check, because they sit in the working tree
 * without being part of any change.
 */
export function defaultTestGate(cwd: string = process.cwd()): TestGate {
  const dbPath = resolveDbPath();
  const timeout = Number(envSetting('SDD_TEST_TIMEOUT_MS'));
  const fileCommand = envSetting('SDD_TEST_FILE_COMMAND');
  return createGitTestGate({
    repoDir: cwd,
    command: envSetting('SDD_TEST_COMMAND') ?? 'npm test',
    ...(Number.isFinite(timeout) && timeout > 0 ? { timeoutMs: timeout } : {}),
    scopeMode: envSetting('SDD_SCOPE_MODE') === 'strict' ? 'strict' : 'warn',
    proof: envSetting('SDD_PROOF') !== 'off',
    ...(fileCommand === undefined ? {} : { fileCommand }),
    ignorePaths: [
      resolve(cwd, CURRENT_SPEC_FILE),
      dbPath,
      `${dbPath}-wal`,
      `${dbPath}-shm`,
      `${dbPath}-journal`,
    ],
  });
}

/**
 * HEAD of the session's repository, or null outside a git checkout.
 *
 * Recorded when a task is claimed, so the gate can later diff from it (scope) and run the
 * named tests against it (fail-before proof). Read by the server, never taken from the
 * agent: the agent does not get to say where its own change began.
 */
export function currentHead(cwd: string): string | null {
  const result = spawnSync('git', ['rev-parse', 'HEAD'], { cwd, encoding: 'utf8' });
  const head = result.status === 0 ? result.stdout.trim() : '';
  return /^[0-9a-f]{40}$/.test(head) ? head : null;
}

export function createSddServer(options: ServerOptions = {}): McpServer {
  const db = (): Db => options.db ?? getDb();
  const repoDir = options.cwd === undefined ? process.cwd() : options.cwd;
  const gateMode = options.gateMode ?? (envSetting('SDD_GATE') === 'ci' ? 'ci' : 'local');
  const specId = (): string => options.specId ?? requireSpecId(repoDir ?? process.cwd());
  const gate = (): TestGate => {
    if (options.gate !== undefined) return options.gate;
    if (repoDir === null) {
      throw new ValidationError(
        'this MCP session has no repository bound, so the test gate cannot run here. ' +
          'Complete the task from a session started in the repository (npm run connect), ' +
          'or ask the server operator to list the repository in SDD_MCP_REPOS.',
        {},
      );
    }
    return defaultTestGate(repoDir);
  };

  const server = new McpServer({
    name: 'agentforge-sdd',
    version: '0.1.0',
  });

  server.registerTool(
    'get_approved_spec',
    {
      title: 'Get the approved spec',
      description:
        'Returns the approved requirements, design and task list for the spec this session ' +
        'is implementing. Read this first: it is the contract the implementation must satisfy. ' +
        'Requirements and design have been approved by a human and must not be reinterpreted.',
      inputSchema: {},
      annotations: { readOnlyHint: true },
    },
    () =>
      run(() => {
        const id = specId();
        const spec = requireSpecById(db(), id);

        const requirements = getHeadArtifact(db(), id, 'requirements');
        const design = getHeadArtifact(db(), id, 'design');
        const tasks = getHeadArtifact(db(), id, 'tasks');

        return {
          spec_id: spec.id,
          title: spec.title,
          status: spec.status,
          mode: spec.mode,
          implementation_permitted: isImplementationState(spec.status),
          requirements_markdown: requirements?.contentMd ?? null,
          design_markdown: design?.contentMd ?? null,
          tasks_markdown: tasks?.contentMd ?? null,
          // Surfaced so the agent can cite the exact approved version in its evidence.
          approved_versions: {
            requirements: requirements?.version ?? null,
            design: design?.version ?? null,
            tasks: tasks?.version ?? null,
          },
        };
      }),
  );

  server.registerTool(
    'next_task',
    {
      title: 'Get the next task',
      description:
        'Returns the next task whose dependencies are all complete, or null when none is ' +
        'available. An in-progress task is returned first, so a reconnecting session resumes ' +
        'the task it already claimed rather than starting a second one. Do not pick a task ' +
        'yourself from the task list: dependency order is enforced here.',
      inputSchema: {},
      annotations: { readOnlyHint: true },
    },
    () =>
      run(() => {
        const id = specId();
        const spec = requireSpecById(db(), id);
        const task = nextAvailableTask(db(), id);
        const all = listTasks(db(), id);
        const broken = tasksWithMissingDependencies(db(), id);

        return {
          spec_status: spec.status,
          implementation_permitted: isImplementationState(spec.status),
          task,
          remaining: all.filter((t) => t.status !== 'completed').length,
          completed: all.filter((t) => t.status === 'completed').length,
          blocked: all.filter((t) => t.status === 'blocked').map((t) => t.task_key),
          // A task depending on something that does not exist can never start, so the
          // planning bug is surfaced rather than appearing as "no work available".
          unstartable_due_to_missing_dependencies: broken,
        };
      }),
  );

  server.registerTool(
    'start_task',
    {
      title: 'Claim a task',
      description:
        'Claims a task before editing any files. Refused if the spec is not released for ' +
        'implementation, if the task has incomplete dependencies, or if another task is ' +
        'already in progress. File edits are separately blocked until a spec is in an ' +
        'implementation state, so claiming a task is not optional.',
      inputSchema: {
        task_key: TaskIdSchema.describe('The task to claim, e.g. TASK-001.'),
      },
    },
    ({ task_key }) =>
      run(() => {
        const id = specId();
        const spec = requireSpecById(db(), id);

        const task = startTask(db(), {
          specId: id,
          taskKey: task_key,
          actor: AGENT,
          expectedVersion: spec.version,
          startCommit: repoDir === null ? null : currentHead(repoDir),
        });

        return {
          task,
          // Repeated here so the agent has the acceptance criteria in front of it without
          // another round trip; these are what "done" means for this task.
          verifies: task.verifies,
          requirement_ids: task.requirement_ids,
        };
      }),
  );

  server.registerTool(
    'complete_task',
    {
      title: 'Complete a task, through the test gate',
      description:
        'Marks the claimed task complete, but only if the test gate passes. First commit your ' +
        'change. Then pass that commit hash and, for every acceptance criterion the task ' +
        'verifies (see start_task), the test that covers it. The orchestrator checks the ' +
        'commit is HEAD and the working tree is clean, checks each named test file exists in ' +
        'that commit, runs the repository test command, and records the result. It then runs ' +
        'the named tests against the commit the task was claimed at: they must FAIL there and ' +
        'pass now, which proves they test your change. It also lists every file changed since ' +
        'the claim; deleting an existing test is always refused. If any check fails, the task ' +
        'stays in progress and the reason is returned: fix it, commit again and retry. Evidence is still mandatory and is recorded in the audit ' +
        'trail. Completing the last task moves the spec to DONE.',
      inputSchema: {
        task_key: TaskIdSchema.describe('The task being completed, e.g. TASK-001.'),
        evidence: z
          .string()
          .min(20, 'evidence must actually describe the change')
          .max(10_000)
          .describe(
            'What changed and how it was verified. Name the files and the tests that pass.',
          ),
        commit: z
          .string()
          .regex(/^[0-9a-fA-F]{7,40}$/, 'commit must be a git commit hash')
          .describe('The commit that holds the change (git rev-parse HEAD). Must be HEAD.'),
        tests: z
          .array(
            z.strictObject({
              criterion_id: AcceptanceCriterionIdSchema.describe('e.g. AC-001'),
              test_ref: z
                .string()
                .min(1)
                .max(400)
                .describe(
                  'Repository-relative test file, optionally " > " and the test name, e.g. ' +
                    '"src/billing/gst.test.ts > rejects a missing GSTIN".',
                ),
            }),
          )
          .max(30)
          .describe(
            'One entry per acceptance criterion the task verifies, and no others. Empty only ' +
              'when the task verifies no criteria.',
          ),
      },
    },
    ({ task_key, evidence, commit, tests }) =>
      run(() => {
        const id = specId();
        const spec = requireSpecById(db(), id);
        const refs = tests.map((t) => ({ criterionId: t.criterion_id, testRef: t.test_ref }));

        // A spec linked to GitHub is verified by that repository's CI, never here.
        if (spec.githubRepo !== null) {
          const claim = claimCiCompletion(db(), {
            specId: id,
            taskKey: task_key,
            evidence,
            commit,
            tests: refs,
            actor: AGENT,
          });
          return {
            task_key,
            ci_claim: claim.id,
            verified_by: spec.githubRepo,
            next_hint:
              `Recorded. Push commit ${commit} to ${spec.githubRepo}: its AgentForge CI job ` +
              'runs the gate and completes the task if it passes. The task stays in progress ' +
              'until then, so call next_task once CI has reported. If CI refuses it, fix the ' +
              'change, commit, and call complete_task again with the new commit.',
          };
        }
        if (gateMode === 'ci') {
          throw new ValidationError(
            'this server does not run tests. Link the spec to its GitHub repository so its CI ' +
              'verifies tasks (POST /api/specs/:id/github, or the Link to GitHub button).',
            { spec_id: id },
          );
        }

        const result = completeTask(db(), {
          specId: id,
          taskKey: task_key,
          evidence,
          actor: AGENT,
          expectedVersion: spec.version,
          commit,
          tests: refs,
          gate: gate(),
        });

        return {
          task: result.task,
          remaining: result.remaining,
          spec_completed: result.specCompleted,
          test_gate:
            result.testRun === null
              ? { replayed: true }
              : {
                  passed: result.testRun.passed,
                  commit: result.testRun.commit_sha,
                  command: result.testRun.command,
                  duration_ms: result.testRun.duration_ms,
                  proof: result.testRun.proof,
                  scope: result.testRun.scope,
                },
          next_hint:
            result.remaining > 0
              ? 'Call next_task for the next available task.'
              : 'All tasks are complete; the spec has moved to DONE.',
        };
      }),
  );

  server.registerTool(
    'release_task',
    {
      title: 'Give back a claimed task',
      description:
        'Releases the task you claimed without completing it, returning it to pending so it ' +
        'can be claimed again. Use this when you are abandoning the work — not when something ' +
        'is blocking it, which is what block_task records. A reason is required and is written ' +
        'to the audit trail.',
      inputSchema: {
        task_key: TaskIdSchema.describe('The claimed task to give back, e.g. TASK-001.'),
        reason: z
          .string()
          .min(10, 'say why the claim is being given up')
          .max(2000)
          .describe('Why the claim is being released.'),
      },
    },
    ({ task_key, reason }) =>
      run(() => {
        const id = specId();
        const spec = requireSpecById(db(), id);

        const task = releaseTask(db(), {
          specId: id,
          taskKey: task_key,
          reason,
          actor: AGENT,
          expectedVersion: spec.version,
        });

        return {
          task,
          spec_status: requireSpecById(db(), id).status,
          next_hint: 'The task is pending again. Call next_task when you are ready to resume.',
        };
      }),
  );

  server.registerTool(
    'get_acceptance_criteria',
    {
      title: 'Get acceptance criteria for a task',
      description:
        'Returns the full Given/When/Then acceptance criteria a task must make pass, taken ' +
        'from the approved requirements. Use this to decide whether the task is actually done ' +
        'rather than judging by eye.',
      inputSchema: {
        task_key: TaskIdSchema.describe('The task whose criteria to fetch, e.g. TASK-001.'),
      },
      annotations: { readOnlyHint: true },
    },
    ({ task_key }) =>
      run(() => {
        const id = specId();
        const task = getTask(db(), id, task_key);
        if (task === undefined) {
          return { task_key, error: 'no such task for this spec' };
        }

        const artifact = getHeadArtifact(db(), id, 'requirements');
        if (artifact === undefined) {
          return { task_key, criteria: [], note: 'no requirements artifact exists' };
        }

        const requirements = parseJsonColumn(
          RequirementsProposalSchema,
          artifact.contentJson,
          `artifact_versions.content_json (requirements v${String(artifact.version)})`,
        );

        const wanted = new Set(task.verifies);
        const criteria = requirements.requirements.flatMap((requirement) =>
          requirement.acceptance_criteria
            .filter((criterion) => wanted.has(criterion.id))
            .map((criterion) => ({ ...criterion, requirement_id: requirement.id })),
        );

        return { task_key, criteria };
      }),
  );

  return server;
}
