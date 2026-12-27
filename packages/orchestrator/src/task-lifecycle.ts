import {
  IMPLEMENTATION_STATES,
  NotFoundError,
  ScopeReportSchema,
  type TaskRow as TaskRowView,
  TransitionError,
  ValidationError,
  isImplementationState,
} from '@agentforge/contract';
import { type Db, parseJsonColumn, schema } from '@agentforge/db';
import { and, eq } from 'drizzle-orm';
import { newCorrelationId } from './logger.ts';
import { listTasks } from './tasks.ts';
import { gateAllows, type GateRun, type TestGate, type TestRef } from './test-gate.ts';
import { recordTestRunInTx, type TestRunView } from './test-runs.ts';
import { requireSpec, transitionInTx } from './transition.ts';
import type { Actor, Tx } from './types.ts';

/**
 * The actor credited with the state change.
 *
 * An agent requests; the orchestrator transitions. Keeping that rule here matters even
 * though neither of these edges is an approval gate: the transition table does not admit
 * `agent` on them, and widening it to make a convenience work would erode the one
 * property the audit log is for. The requesting agent is recorded in the entry's payload,
 * so attribution is not lost.
 */
const ORCHESTRATOR: Actor = { id: 'orchestrator', type: 'orchestrator' };

/**
 * Task lifecycle: claiming and completing work.
 *
 * These are the writes the implementation phase makes, reached through the MCP server
 * rather than called directly. Everything the implementing agent could get wrong is
 * checked here rather than trusted to it, because the agent is the least reliable
 * participant in the system and the one with the most incentive to proceed.
 */

/** Reads tasks inside an open transaction, so checks and writes see one snapshot. */
function tasksInTx(tx: Tx, specId: string): readonly TaskRowView[] {
  // Re-uses the same row mapping as the read path by selecting through Drizzle and
  // delegating; listTasks is safe to call with a transaction handle because Drizzle's
  // better-sqlite3 driver shares the connection.
  return listTasks(tx as unknown as Db, specId);
}

export interface StartTaskInput {
  readonly specId: string;
  readonly taskKey: string;
  readonly actor: Actor;
  readonly expectedVersion: number;
  readonly correlationId?: string;
  /**
   * HEAD of the implementing repository when the task is claimed, if it is a git checkout.
   * The gate diffs from here for the scope check and runs the fail-before proof here.
   */
  readonly startCommit?: string | null;
}

/**
 * Claims a task for implementation.
 *
 * Three things are enforced rather than trusted: the spec must be in an implementation
 * state, the task's dependencies must be complete, and only one task may be in progress
 * at a time — an agent that claimed two would produce a change nobody could review as a
 * single unit.
 *
 * Claiming the first task is what moves the spec from READY_FOR_IMPLEMENTATION to
 * IMPLEMENTING, so the recorded state follows reality without the agent asking.
 */
export function startTask(db: Db, input: StartTaskInput): TaskRowView {
  const correlationId = input.correlationId ?? newCorrelationId();

  return db.transaction(
    (tx): TaskRowView => {
      const spec = requireSpec(tx, input.specId);

      if (!isImplementationState(spec.status)) {
        throw new TransitionError(
          'PRECONDITION_FAILED',
          `tasks may only be started while the spec is in ${IMPLEMENTATION_STATES.join(
            ' or ',
          )}; it is in ${spec.status}`,
          { spec_id: spec.id, actual_state: spec.status },
        );
      }

      const all = tasksInTx(tx, input.specId);
      const task = all.find((t) => t.task_key === input.taskKey);

      if (task === undefined) {
        throw new NotFoundError(`task ${input.taskKey} does not exist for this spec`, {
          spec_id: input.specId,
          task_key: input.taskKey,
        });
      }

      // Idempotent: a reconnecting agent re-claiming its own task is not an error.
      if (task.status === 'in_progress') return task;

      if (task.status !== 'pending') {
        throw new TransitionError(
          'PRECONDITION_FAILED',
          `task ${input.taskKey} is ${task.status}, so it cannot be started`,
          { spec_id: input.specId, task_key: input.taskKey, status: task.status },
        );
      }

      const running = all.find((t) => t.status === 'in_progress');
      if (running !== undefined) {
        throw new TransitionError(
          'PRECONDITION_FAILED',
          `task ${running.task_key} is already in progress; complete it before starting another`,
          { spec_id: input.specId, in_progress: running.task_key },
        );
      }

      const completed = new Set(all.filter((t) => t.status === 'completed').map((t) => t.task_key));
      const blockedBy = task.depends_on.filter((dep) => !completed.has(dep));
      if (blockedBy.length > 0) {
        throw new TransitionError(
          'PRECONDITION_FAILED',
          `task ${input.taskKey} depends on incomplete task(s): ${blockedBy.join(', ')}`,
          { spec_id: input.specId, task_key: input.taskKey, blocked_by: blockedBy },
        );
      }

      const startedAt = new Date().toISOString();
      tx.update(schema.tasks)
        .set({ status: 'in_progress', startedAt, startCommit: input.startCommit ?? null })
        .where(and(eq(schema.tasks.specId, input.specId), eq(schema.tasks.taskKey, input.taskKey)))
        .run();

      if (spec.status === 'READY_FOR_IMPLEMENTATION') {
        transitionInTx(tx, {
          specId: spec.id,
          from: 'READY_FOR_IMPLEMENTATION',
          to: 'IMPLEMENTING',
          actor: ORCHESTRATOR,
          expectedVersion: input.expectedVersion,
          reason: `Implementation started on ${input.taskKey}.`,
          payload: { task_key: input.taskKey, requested_by: input.actor.id },
          correlationId,
        });
      }

      return { ...task, status: 'in_progress', started_at: startedAt };
    },
    { behavior: 'immediate' },
  );
}

/** What the gate needs from the record: where the task began and what it may touch. */
export function gateContext(
  tx: Tx,
  specId: string,
  taskKey: string,
): { startCommit: string | null; cited: string[]; earlier: string[] } {
  const row = tx
    .select({ start: schema.tasks.startCommit })
    .from(schema.tasks)
    .where(and(eq(schema.tasks.specId, specId), eq(schema.tasks.taskKey, taskKey)))
    .all()[0];
  const task = tasksInTx(tx, specId).find((t) => t.task_key === taskKey);
  const cited = [...new Set((task?.source_refs ?? []).map((r) => r.file))];

  const earlier = new Set<string>();
  const runs = tx
    .select({ task: schema.taskTestRuns.taskKey, scope: schema.taskTestRuns.scopeReport })
    .from(schema.taskTestRuns)
    .where(eq(schema.taskTestRuns.specId, specId))
    .all();
  for (const r of runs) {
    if (r.task === taskKey || r.scope === null) continue;
    const report = parseJsonColumn(ScopeReportSchema, r.scope, 'task_test_runs.scope_report');
    if (report.blocked) continue;
    for (const f of report.files) if (f.in_scope && f.change !== 'deleted') earlier.add(f.path);
  }

  return { startCommit: row?.start ?? null, cited, earlier: [...earlier] };
}

/** The first reason a run refused a completion, in words an agent can act on. */
export function refusalReason(run: GateRun): string {
  if (!run.passed) {
    const exit = run.exitCode === null ? 'did not finish' : `exited ${String(run.exitCode)}`;
    return (
      `\`${run.command}\` ${exit} at commit ${run.commit.slice(0, 12)}. Output (tail):\n` +
      `${run.outputTail}\n`
    );
  }
  if (run.proof !== null && !run.proof.failed_before) {
    return (
      `fail-before proof did not hold: ${run.proof.reason ?? 'unknown'}. A test that passes ` +
      'before the change does not test it; make each named test assert the new behaviour. ' +
      `Output (tail):\n${run.proof.output_tail}\n`
    );
  }
  if ((run.secrets?.length ?? 0) > 0) {
    const where = (run.secrets ?? []).map((f) => `${f.path}:${String(f.line)} (${f.kind})`);
    return (
      `the change adds what looks like a credential at ${where.join(', ')}. Remove it, ` +
      'rotate the key if it was ever real, and load it from the environment instead.'
    );
  }
  const out = (run.scope?.files ?? []).filter((f) => !f.in_scope);
  return `the change is out of the task's scope (${out
    .map((f) => `${f.path}: ${f.reason}`)
    .join('; ')}). Restore those files or release the task.`;
}

export interface CompleteTaskInput {
  readonly specId: string;
  readonly taskKey: string;
  readonly evidence: string;
  readonly actor: Actor;
  readonly expectedVersion: number;
  readonly correlationId?: string;
  /** The commit the agent says holds the work. The gate checks it is HEAD. */
  readonly commit: string;
  /**
   * One entry per acceptance criterion the task verifies, naming the test that covers it.
   * Must cover exactly the task's `verifies` list: no criterion left out, none invented.
   */
  readonly tests: readonly TestRef[];
  /** Runs the repository's tests. Injected; see `createGitTestGate`. */
  readonly gate: TestGate;
}

export interface CompleteTaskResult {
  readonly task: TaskRowView;
  /** True when this was the last outstanding task and the spec moved to DONE. */
  readonly specCompleted: boolean;
  readonly remaining: number;
  /** The gate run that allowed the completion; null when this call was a replay. */
  readonly testRun: TestRunView | null;
}

/**
 * Checks the agent's criterion-to-test mapping against what the task promised.
 *
 * Exact coverage, not "at least one": a task that verifies AC-001 and AC-002 and names a
 * test only for AC-001 has not shown that AC-002 holds, and a test named for a criterion
 * the task does not verify is either a typo or an attempt to pad the trace.
 */
export function assertCoverage(task: TaskRowView, tests: readonly TestRef[]): void {
  const named = tests.map((t) => t.criterionId);
  const duplicated = named.filter((id, i) => named.indexOf(id) !== i);
  if (duplicated.length > 0) {
    throw new ValidationError(
      `each acceptance criterion takes one test reference; repeated: ${[...new Set(duplicated)].join(', ')}`,
      { task_key: task.task_key, duplicated },
    );
  }

  const unknown = named.filter((id) => !task.verifies.includes(id));
  if (unknown.length > 0) {
    throw new ValidationError(
      `task ${task.task_key} does not verify ${unknown.join(', ')}; it verifies ${
        task.verifies.length > 0 ? task.verifies.join(', ') : 'no criteria'
      }`,
      { task_key: task.task_key, unknown, verifies: task.verifies },
    );
  }

  const missing = task.verifies.filter((id) => !named.includes(id));
  if (missing.length > 0) {
    throw new ValidationError(
      `task ${task.task_key} verifies ${task.verifies.join(', ')}, but no test was named for ${missing.join(', ')}`,
      { task_key: task.task_key, missing },
    );
  }
}

/**
 * Records a task as complete, with evidence, once the test gate passes.
 *
 * The agent's evidence is still mandatory, but it is no longer sufficient. Completion now
 * requires three things the agent cannot assert into existence:
 *
 * 1. a test named for every acceptance criterion the task verifies, and only those;
 * 2. a clean working tree whose HEAD is the commit the agent names; and
 * 3. the repository's test command exiting 0 at that commit.
 *
 * Every gate run is recorded, pass or fail, in the append-only `task_test_runs` table. A
 * failing run is recorded *and* the completion refused, so the history shows the attempt.
 *
 * The tests run outside any transaction: a suite can take minutes, and holding SQLite's
 * write lock that long would stall every other writer. State is therefore checked twice,
 * before the run and again inside the transaction that records it, so a task released or
 * completed while the tests ran is not completed a second time.
 *
 * When the last task completes, the spec moves to DONE. That is safe to derive rather
 * than ask for: DONE is not an approval gate, and it is now reached only through passing
 * gate runs.
 */
export function completeTask(db: Db, input: CompleteTaskInput): CompleteTaskResult {
  const correlationId = input.correlationId ?? newCorrelationId();

  if (input.evidence.trim().length === 0) {
    throw new ValidationError('completion evidence must not be empty', {
      spec_id: input.specId,
      task_key: input.taskKey,
    });
  }

  /** The checks both phases share: the spec is IMPLEMENTING and the task is claimed or done. */
  const check = (tx: Tx): { task: TaskRowView; all: readonly TaskRowView[] } => {
    const spec = requireSpec(tx, input.specId);

    if (spec.status !== 'IMPLEMENTING') {
      throw new TransitionError(
        'PRECONDITION_FAILED',
        `tasks may only be completed while the spec is IMPLEMENTING; it is in ${spec.status}`,
        { spec_id: spec.id, actual_state: spec.status },
      );
    }

    const all = tasksInTx(tx, input.specId);
    const task = all.find((t) => t.task_key === input.taskKey);

    if (task === undefined) {
      throw new NotFoundError(`task ${input.taskKey} does not exist for this spec`, {
        spec_id: input.specId,
        task_key: input.taskKey,
      });
    }

    if (task.status !== 'in_progress' && task.status !== 'completed') {
      throw new TransitionError(
        'PRECONDITION_FAILED',
        `task ${input.taskKey} is ${task.status}; it must be started before it can be completed`,
        { spec_id: input.specId, task_key: input.taskKey, status: task.status },
      );
    }

    return { task, all };
  };

  const before = db.transaction((tx) => check(tx));

  // Idempotent: a retried completion is not a second completion, and does not re-run the
  // suite.
  if (before.task.status === 'completed') {
    return {
      task: before.task,
      specCompleted: false,
      remaining: before.all.filter((t) => t.status !== 'completed').length,
      testRun: null,
    };
  }

  assertCoverage(before.task, input.tests);

  // Throws on a request that cannot be checked (wrong commit, dirty tree, missing test
  // file); returns a failed run when the tests ran and failed.
  const context = db.transaction((tx) => gateContext(tx, input.specId, input.taskKey));
  const run = input.gate.verify({
    commit: input.commit,
    tests: input.tests,
    startCommit: context.startCommit,
    citedFiles: context.cited,
    earlierFiles: context.earlier,
  });

  const outcome = db.transaction(
    (tx): CompleteTaskResult => {
      const { task, all } = check(tx);
      if (task.status !== 'in_progress') {
        throw new TransitionError(
          'PRECONDITION_FAILED',
          `task ${input.taskKey} changed to ${task.status} while its tests ran`,
          { spec_id: input.specId, task_key: input.taskKey, status: task.status },
        );
      }

      const testRun = recordTestRunInTx(tx, {
        specId: input.specId,
        taskKey: input.taskKey,
        run,
        tests: input.tests,
        requestedBy: input.actor.id,
        correlationId,
        scope: run.scope,
        proof: run.proof,
        secrets: run.secrets,
      });

      if (!gateAllows(run)) {
        // Committed so the failed run stays on the record; the refusal is thrown below.
        return { task, specCompleted: false, remaining: -1, testRun };
      }

      const completedAt = new Date().toISOString();
      tx.update(schema.tasks)
        .set({ status: 'completed', completedAt, completionEvidence: input.evidence })
        .where(and(eq(schema.tasks.specId, input.specId), eq(schema.tasks.taskKey, input.taskKey)))
        .run();

      const remaining = all.filter(
        (t) => t.task_key !== input.taskKey && t.status !== 'completed',
      ).length;

      let specCompleted = false;
      if (remaining === 0) {
        transitionInTx(tx, {
          specId: input.specId,
          from: 'IMPLEMENTING',
          to: 'DONE',
          actor: ORCHESTRATOR,
          expectedVersion: input.expectedVersion,
          reason: 'Every task is complete, each on a passing test-gate run.',
          payload: {
            last_task: input.taskKey,
            task_count: all.length,
            requested_by: input.actor.id,
            commit: run.commit,
          },
          correlationId,
        });
        specCompleted = true;
      }

      return {
        task: {
          ...task,
          status: 'completed',
          completed_at: completedAt,
          completion_evidence: input.evidence,
        },
        specCompleted,
        remaining,
        testRun,
      };
    },
    { behavior: 'immediate' },
  );

  if (outcome.testRun !== null && !gateAllows(run)) {
    throw new TransitionError(
      'PRECONDITION_FAILED',
      `the test gate refused ${input.taskKey}: ${refusalReason(run)} The task stays in progress.`,
      {
        spec_id: input.specId,
        task_key: input.taskKey,
        commit: run.commit,
        exit_code: run.exitCode,
        test_run_id: outcome.testRun.id,
      },
    );
  }

  return outcome;
}

export interface BlockTaskInput {
  readonly specId: string;
  readonly taskKey: string;
  readonly reason: string;
}

/** Marks a task blocked, with a reason, so a stuck run is visible rather than silent. */
export function blockTask(db: Db, input: BlockTaskInput): TaskRowView {
  if (input.reason.trim().length === 0) {
    throw new ValidationError('a blocking reason must be given', {
      spec_id: input.specId,
      task_key: input.taskKey,
    });
  }

  return db.transaction(
    (tx): TaskRowView => {
      const all = tasksInTx(tx, input.specId);
      const task = all.find((t) => t.task_key === input.taskKey);

      if (task === undefined) {
        throw new NotFoundError(`task ${input.taskKey} does not exist for this spec`, {
          spec_id: input.specId,
          task_key: input.taskKey,
        });
      }

      if (task.status === 'completed') {
        throw new TransitionError(
          'PRECONDITION_FAILED',
          `task ${input.taskKey} is already complete and cannot be blocked`,
          { spec_id: input.specId, task_key: input.taskKey },
        );
      }

      tx.update(schema.tasks)
        .set({ status: 'blocked', completionEvidence: input.reason })
        .where(and(eq(schema.tasks.specId, input.specId), eq(schema.tasks.taskKey, input.taskKey)))
        .run();

      return { ...task, status: 'blocked', completion_evidence: input.reason };
    },
    { behavior: 'immediate' },
  );
}

export interface ReleaseTaskInput {
  readonly specId: string;
  readonly taskKey: string;
  readonly reason: string;
  readonly actor: Actor;
  readonly expectedVersion: number;
  readonly correlationId?: string;
}

/**
 * Gives a claimed task back without completing it.
 *
 * This exists because the edge it drives — `IMPLEMENTING -> READY_FOR_IMPLEMENTATION` —
 * was legal in the transition table and reachable by nothing. A session that claimed a
 * task and then stopped (the agent crashed, the developer changed their mind, the task
 * turned out to belong to someone else) left the spec in `IMPLEMENTING` forever, with
 * nothing in progress and no way back: `start_task` refuses a second claim while one is
 * open, so the spec could not move at all.
 *
 * Releasing is deliberately distinct from blocking. A blocked task is a *finding* — it
 * stays blocked, with a reason, because something really is in the way. A released task
 * returns to `pending` and is immediately claimable again, because nothing is wrong with
 * the task; the claim was simply abandoned.
 *
 * A reason is still required. An append-only audit log that recorded claims appearing
 * and vanishing without explanation would be worse than one that never recorded them.
 */
export function releaseTask(db: Db, input: ReleaseTaskInput): TaskRowView {
  if (input.reason.trim().length === 0) {
    throw new ValidationError('a reason must be given for releasing a claimed task', {
      spec_id: input.specId,
      task_key: input.taskKey,
    });
  }

  const correlationId = input.correlationId ?? newCorrelationId();

  return db.transaction(
    (tx): TaskRowView => {
      const spec = requireSpec(tx, input.specId);
      const all = tasksInTx(tx, input.specId);
      const task = all.find((t) => t.task_key === input.taskKey);

      if (task === undefined) {
        throw new NotFoundError(`task ${input.taskKey} does not exist for this spec`, {
          spec_id: input.specId,
          task_key: input.taskKey,
        });
      }

      if (task.status !== 'in_progress') {
        throw new TransitionError(
          'PRECONDITION_FAILED',
          `task ${input.taskKey} is ${task.status}, not in progress, so there is no claim to release`,
          { spec_id: input.specId, task_key: input.taskKey, status: task.status },
        );
      }

      tx.update(schema.tasks)
        .set({ status: 'pending', startedAt: null, startCommit: null })
        .where(and(eq(schema.tasks.specId, input.specId), eq(schema.tasks.taskKey, input.taskKey)))
        .run();

      // Only when nothing else is running. The guard is for a future multi-task server:
      // releasing one of two open claims must not tell the spec that implementation has
      // stopped, because it has not.
      const stillRunning = all.some(
        (t) => t.task_key !== input.taskKey && t.status === 'in_progress',
      );

      if (spec.status === 'IMPLEMENTING' && !stillRunning) {
        transitionInTx(tx, {
          specId: spec.id,
          from: 'IMPLEMENTING',
          to: 'READY_FOR_IMPLEMENTATION',
          actor: ORCHESTRATOR,
          expectedVersion: input.expectedVersion,
          reason: `Claim on ${input.taskKey} released: ${input.reason}`,
          payload: { task_key: input.taskKey, released_by: input.actor.id },
          correlationId,
        });
      }

      return { ...task, status: 'pending', started_at: null };
    },
    { behavior: 'immediate' },
  );
}
