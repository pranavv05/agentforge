import { z } from 'zod';
import { type Db, parseJsonColumn, schema } from '@agentforge/db';
import { and, asc, eq, sql } from 'drizzle-orm';
import { newId } from './ids.ts';
import {
  type ScopeReport,
  ScopeReportSchema,
  type SecretFinding,
  SecretFindingSchema,
  type TestProof,
  TestProofSchema,
} from '@agentforge/contract';
import type { GateRun, TestRef } from './test-gate.ts';
import type { Tx } from './types.ts';

/**
 * Persistence for the test gate's runs.
 *
 * The table is append-only at the database level (migration 0006), so a failed run that
 * refused a completion stays on the record next to the passing run that later allowed it.
 */

const SecretFindingsSchema = z.array(SecretFindingSchema);

const StoredTestRefsSchema = z.array(
  z.strictObject({ criterion_id: z.string(), test_ref: z.string() }),
);

export interface TestRunView {
  readonly id: string;
  readonly spec_id: string;
  readonly task_key: string;
  readonly commit_sha: string;
  readonly command: string;
  readonly exit_code: number | null;
  readonly passed: boolean;
  readonly test_refs: readonly { readonly criterion_id: string; readonly test_ref: string }[];
  readonly output_tail: string;
  readonly duration_ms: number;
  readonly requested_by: string;
  readonly created_at: string;
  readonly scope: ScopeReport | null;
  readonly proof: TestProof | null;
  readonly secrets: readonly SecretFinding[] | null;
}

type Row = typeof schema.taskTestRuns.$inferSelect;

function toView(row: Row): TestRunView {
  return {
    id: row.id,
    spec_id: row.specId,
    task_key: row.taskKey,
    commit_sha: row.commitSha,
    command: row.command,
    exit_code: row.exitCode,
    passed: row.passed === 1,
    test_refs: parseJsonColumn(StoredTestRefsSchema, row.testRefs, 'task_test_runs.test_refs'),
    output_tail: row.outputTail,
    duration_ms: row.durationMs,
    requested_by: row.requestedBy,
    created_at: row.createdAt,
    scope:
      row.scopeReport === null
        ? null
        : parseJsonColumn(ScopeReportSchema, row.scopeReport, 'task_test_runs.scope_report'),
    proof:
      row.proof === null
        ? null
        : parseJsonColumn(TestProofSchema, row.proof, 'task_test_runs.proof'),
    secrets:
      row.secretFindings === null
        ? null
        : parseJsonColumn(
            SecretFindingsSchema,
            row.secretFindings,
            'task_test_runs.secret_findings',
          ),
  };
}

export interface RecordTestRunInput {
  readonly specId: string;
  readonly taskKey: string;
  readonly run: GateRun;
  readonly tests: readonly TestRef[];
  readonly requestedBy: string;
  readonly correlationId: string;
  /** What changed between the task's start commit and the gate commit (migration 0007). */
  readonly scope?: ScopeReport | null;
  /** The named tests run against the start commit (migration 0007). */
  readonly proof?: TestProof | null;
  /** Credential-shaped findings in the added lines (migration 0008). */
  readonly secrets?: readonly SecretFinding[] | null;
}

/** Inserts one run inside the caller's transaction. */
export function recordTestRunInTx(tx: Tx, input: RecordTestRunInput): TestRunView {
  const row: Row = {
    id: newId('tst'),
    specId: input.specId,
    taskKey: input.taskKey,
    commitSha: input.run.commit,
    command: input.run.command,
    exitCode: input.run.exitCode,
    passed: input.run.passed ? 1 : 0,
    testRefs: JSON.stringify(
      input.tests.map((t) => ({ criterion_id: t.criterionId, test_ref: t.testRef })),
    ),
    outputTail: input.run.outputTail,
    durationMs: input.run.durationMs,
    requestedBy: input.requestedBy,
    correlationId: input.correlationId,
    createdAt: new Date().toISOString(),
    scopeReport:
      input.scope === undefined || input.scope === null ? null : JSON.stringify(input.scope),
    proof: input.proof === undefined || input.proof === null ? null : JSON.stringify(input.proof),
    secretFindings:
      input.secrets === undefined || input.secrets === null ? null : JSON.stringify(input.secrets),
  };
  tx.insert(schema.taskTestRuns).values(row).run();
  return toView(row);
}

/** Every recorded run for a spec, oldest first; optionally one task's. */
export function listTestRuns(db: Db, specId: string, taskKey?: string): readonly TestRunView[] {
  const where =
    taskKey === undefined
      ? eq(schema.taskTestRuns.specId, specId)
      : and(eq(schema.taskTestRuns.specId, specId), eq(schema.taskTestRuns.taskKey, taskKey));

  return (
    db
      .select()
      .from(schema.taskTestRuns)
      .where(where)
      // rowid, not id, breaks a tie: two runs recorded in the same millisecond must still
      // come back in the order they happened, and ids are not ordered.
      .orderBy(asc(schema.taskTestRuns.createdAt), asc(sql`rowid`))
      .all()
      .map(toView)
  );
}

/** The contract allows 500 characters for a trace's test reference. */
const MAX_TEST_REF = 500;

/**
 * Test references for the trace matrix, keyed by acceptance-criterion id.
 *
 * Built only from runs that allowed a completion, so the matrix's last column means "a test the gate saw
 * pass", not "a test the agent mentioned". The latest passing run wins for a criterion.
 * Each value carries the commit it passed at, so the trace says where to look.
 */
export function testRefsForSpec(db: Db, specId: string): ReadonlyMap<string, string> {
  const refs = new Map<string, string>();
  for (const run of listTestRuns(db, specId)) {
    // Only runs that allowed a completion: a suite can pass while the fail-before proof
    // or the scope check refused, and that test has not been shown to test anything.
    const allowed =
      run.passed &&
      (run.proof === null || run.proof.failed_before) &&
      !(run.scope?.blocked ?? false) &&
      (run.secrets?.length ?? 0) === 0;
    if (!allowed) continue;
    const at = ` @ ${run.commit_sha.slice(0, 12)}`;
    for (const ref of run.test_refs) {
      const room = MAX_TEST_REF - at.length;
      const name =
        ref.test_ref.length > room ? `${ref.test_ref.slice(0, room - 1)}…` : ref.test_ref;
      refs.set(ref.criterion_id, `${name}${at}`);
    }
  }
  return refs;
}
