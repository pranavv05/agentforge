import {
  type CiClaim,
  NotFoundError,
  TransitionError,
  ValidationError,
  isAgentForgeError,
} from '@agentforge/contract';
import { type Db, schema } from '@agentforge/db';
import { and, asc, eq, sql } from 'drizzle-orm';
import { newId } from './ids.ts';
import { assertCoverage, completeTask, gateContext, refusalReason } from './task-lifecycle.ts';
import { gateAllows, type GateRun, type TestRef } from './test-gate.ts';
import { listTasks } from './tasks.ts';
import { appendAudit, requireSpec } from './transition.ts';
import type { Actor } from './types.ts';

/**
 * The CI gate: a spec's tasks verified by the team's own CI, not by this server.
 *
 * The local gate runs the repository's test command on the machine the server is on.
 * That is right for one developer and wrong for a hosted server, where it would mean
 * running a stranger's code. With the CI gate the work splits in two:
 *
 * 1. The agent's `complete_task` records a **claim**: the commit, the test per criterion,
 *    the evidence. The same coverage rules apply, but nothing runs.
 * 2. The repository's CI fetches the pending claims, runs the very same gate on its own
 *    runner (named tests at the commit, fail-before proof, scope, secrets), and sends the
 *    result back. The server accepts it only from that repository's CI, proven by GitHub's
 *    OIDC token, and only if the run carries a proof and a scope report: a result that
 *    skipped them cannot complete a task.
 *
 * The result goes through `completeTask` like a local run, so it lands in the same
 * append-only `task_test_runs` table and moves the spec to DONE the same way.
 *
 * What it trusts, said plainly: the runner. A result is as honest as the repository's CI,
 * so the hardening that applies to the spec check applies here (a required workflow,
 * CODEOWNERS on `.github/workflows/`).
 */

export type CiClaimRow = typeof schema.ciClaims.$inferSelect;

/** Links a spec to the GitHub repository whose CI verifies it, or unlinks it. */
export function linkGithubRepo(
  db: Db,
  input: { specId: string; repo: string | null; actor: Actor; correlationId: string },
) {
  if (input.repo !== null && !/^[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100}$/.test(input.repo)) {
    throw new ValidationError('a GitHub repository is written owner/name', { repo: input.repo });
  }
  return db.transaction(
    (tx) => {
      const spec = requireSpec(tx, input.specId);
      const now = new Date().toISOString();
      tx.update(schema.specs)
        .set({ githubRepo: input.repo, updatedAt: now })
        .where(eq(schema.specs.id, spec.id))
        .run();
      // Claims waiting for the old repository's CI can never be answered by it now, and must
      // not be answered by the new one: they were made for another repository's code.
      if ((spec.githubRepo ?? '').toLowerCase() !== (input.repo ?? '').toLowerCase()) {
        tx.update(schema.ciClaims)
          .set({ status: 'superseded', resolvedAt: now, detail: 'the spec was linked elsewhere' })
          .where(and(eq(schema.ciClaims.specId, spec.id), eq(schema.ciClaims.status, 'pending')))
          .run();
      }
      // Who may verify a spec's tasks is a governance setting, so changing it is on the record.
      appendAudit(tx, {
        specId: spec.id,
        fromState: spec.status,
        toState: spec.status,
        actor: input.actor,
        reason:
          input.repo === null
            ? 'unlinked from GitHub; the server test gate verifies tasks'
            : `linked to ${input.repo}; its CI verifies tasks`,
        payload: { github_repo: input.repo, previous: spec.githubRepo },
        correlationId: input.correlationId,
      });
      return { ...spec, githubRepo: input.repo, updatedAt: now };
    },
    { behavior: 'immediate' },
  );
}

export interface ClaimCiCompletionInput {
  readonly specId: string;
  readonly taskKey: string;
  readonly evidence: string;
  readonly commit: string;
  readonly tests: readonly TestRef[];
  readonly actor: Actor;
}

/**
 * Records an agent's request to complete a task, for CI to verify.
 *
 * Refused for the same reasons a local completion would be refused before any test runs:
 * the spec is not implementing, the task is not claimed, or the tests do not cover
 * exactly the criteria the task verifies. A second claim for the same task replaces a
 * pending one, so the newest commit is the one CI checks.
 */
export function claimCiCompletion(db: Db, input: ClaimCiCompletionInput): CiClaimRow {
  if (input.evidence.trim().length === 0) {
    throw new ValidationError('completion evidence must not be empty', { task_key: input.taskKey });
  }
  if (!/^[0-9a-f]{7,40}$/i.test(input.commit)) {
    throw new ValidationError('commit must be a git commit hash', { commit: input.commit });
  }
  return db.transaction(
    (tx): CiClaimRow => {
      const spec = requireSpec(tx, input.specId);
      if (spec.githubRepo === null) {
        throw new TransitionError(
          'PRECONDITION_FAILED',
          'this spec is not linked to a GitHub repository, so no CI can verify it; link it first',
          { spec_id: spec.id },
        );
      }
      if (spec.status !== 'IMPLEMENTING') {
        throw new TransitionError(
          'PRECONDITION_FAILED',
          `tasks may only be completed while the spec is IMPLEMENTING; it is in ${spec.status}`,
          { spec_id: spec.id, actual_state: spec.status },
        );
      }
      const task = listTasks(tx as unknown as Db, spec.id).find(
        (t) => t.task_key === input.taskKey,
      );
      if (task === undefined) {
        throw new NotFoundError(`task ${input.taskKey} does not exist for this spec`, {
          task_key: input.taskKey,
        });
      }
      if (task.status !== 'in_progress') {
        throw new TransitionError(
          'PRECONDITION_FAILED',
          `task ${input.taskKey} is ${task.status}; it must be started before it can be completed`,
          { task_key: input.taskKey, status: task.status },
        );
      }
      assertCoverage(task, input.tests);

      const now = new Date().toISOString();
      tx.update(schema.ciClaims)
        .set({ status: 'superseded', resolvedAt: now, detail: 'replaced by a newer claim' })
        .where(
          and(
            eq(schema.ciClaims.specId, spec.id),
            eq(schema.ciClaims.taskKey, input.taskKey),
            eq(schema.ciClaims.status, 'pending'),
          ),
        )
        .run();

      const row: CiClaimRow = {
        id: newId('ci'),
        specId: spec.id,
        taskKey: input.taskKey,
        commitSha: input.commit.toLowerCase(),
        tests: JSON.stringify(
          input.tests.map((t) => ({ criterion_id: t.criterionId, test_ref: t.testRef })),
        ),
        evidence: input.evidence,
        requestedBy: input.actor.id,
        status: 'pending',
        testRunId: null,
        detail: null,
        createdAt: now,
        resolvedAt: null,
      };
      tx.insert(schema.ciClaims).values(row).run();
      return row;
    },
    { behavior: 'immediate' },
  );
}

function testsOf(row: CiClaimRow): { criterion_id: string; test_ref: string }[] {
  return JSON.parse(row.tests) as { criterion_id: string; test_ref: string }[];
}

/** Pending claims for every spec linked to `repo`, with what the runner needs to check them. */
export function pendingCiClaims(db: Db, repo: string): CiClaim[] {
  const rows = db
    .select({ claim: schema.ciClaims })
    .from(schema.ciClaims)
    .innerJoin(schema.specs, eq(schema.specs.id, schema.ciClaims.specId))
    .where(
      and(
        eq(schema.ciClaims.status, 'pending'),
        // GitHub treats owner and name case-insensitively.
        sql`lower(${schema.specs.githubRepo}) = lower(${repo})`,
      ),
    )
    .orderBy(asc(schema.ciClaims.createdAt), asc(schema.ciClaims.id))
    .all();

  return rows.map(({ claim }) => {
    const context = db.transaction((tx) => gateContext(tx, claim.specId, claim.taskKey));
    return {
      id: claim.id,
      spec_id: claim.specId,
      task_key: claim.taskKey,
      commit: claim.commitSha,
      start_commit: context.startCommit,
      tests: testsOf(claim),
      cited_files: context.cited,
      earlier_files: context.earlier,
      created_at: claim.createdAt,
    };
  });
}

export interface ResolveCiClaimResult {
  readonly status: 'passed' | 'refused';
  readonly reason: string | null;
  readonly specCompleted: boolean;
}

/**
 * Applies a CI run to its claim.
 *
 * `repo` is the repository the caller proved it runs in (from its OIDC token); a run from
 * any other repository is refused before anything is read. The run must be for the
 * claimed commit, and, when the task verifies criteria, must carry the fail-before proof
 * and the scope report: without them a green suite proves nothing about this change.
 */
export function resolveCiClaim(
  db: Db,
  input: { claimId: string; repo: string; run: GateRun; correlationId?: string },
): ResolveCiClaimResult {
  const claim = db
    .select()
    .from(schema.ciClaims)
    .where(eq(schema.ciClaims.id, input.claimId))
    .all()[0];
  if (claim === undefined) throw new NotFoundError('no such CI claim', { claim_id: input.claimId });

  const spec = db.transaction((tx) => requireSpec(tx, claim.specId));
  if (spec.githubRepo?.toLowerCase() !== input.repo.toLowerCase()) {
    // Not found rather than forbidden: a repository learns nothing about other teams' specs.
    throw new NotFoundError('no such CI claim', { claim_id: input.claimId });
  }
  if (claim.status !== 'pending') {
    throw new TransitionError('PRECONDITION_FAILED', `this claim is already ${claim.status}`, {
      claim_id: claim.id,
      status: claim.status,
    });
  }

  const settle = (
    status: 'passed' | 'refused',
    detail: string | null,
    testRunId: string | null,
  ) => {
    db.update(schema.ciClaims)
      .set({ status, detail, testRunId, resolvedAt: new Date().toISOString() })
      .where(and(eq(schema.ciClaims.id, claim.id), eq(schema.ciClaims.status, 'pending')))
      .run();
  };

  const tests = testsOf(claim);
  const refuseBeforeRecording = (reason: string): ResolveCiClaimResult => {
    settle('refused', reason, null);
    return { status: 'refused', reason, specCompleted: false };
  };

  if (!input.run.commit.startsWith(claim.commitSha)) {
    return refuseBeforeRecording(
      `CI ran ${input.run.commit.slice(0, 12)}, but the agent claimed ${claim.commitSha.slice(0, 12)}`,
    );
  }
  if (
    tests.length > 0 &&
    input.run.passed &&
    (input.run.proof === null || input.run.scope === null)
  ) {
    return refuseBeforeRecording(
      'the CI run has no fail-before proof or no scope report, so it does not show the tests test this change',
    );
  }

  try {
    const result = completeTask(db, {
      specId: claim.specId,
      taskKey: claim.taskKey,
      evidence: claim.evidence,
      actor: { id: claim.requestedBy, type: 'agent' },
      expectedVersion: spec.version,
      commit: input.run.commit,
      tests: tests.map((t) => ({ criterionId: t.criterion_id, testRef: t.test_ref })),
      // The runner already ran the gate; this hands its verdict to the same code path.
      gate: { verify: () => input.run },
      ...(input.correlationId === undefined ? {} : { correlationId: input.correlationId }),
    });
    settle('passed', null, result.testRun?.id ?? null);
    return { status: 'passed', reason: null, specCompleted: result.specCompleted };
  } catch (error) {
    if (!isAgentForgeError(error)) throw error;
    const reason = gateAllows(input.run) ? error.message : refusalReason(input.run);
    const runId =
      typeof error.details === 'object' && error.details !== null && 'test_run_id' in error.details
        ? String(error.details.test_run_id)
        : null;
    settle('refused', reason, runId);
    return { status: 'refused', reason, specCompleted: false };
  }
}
