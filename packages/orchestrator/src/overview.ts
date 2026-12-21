import type { OverviewResponse, SpecState } from '@agentforge/contract';
import { type Db, schema } from '@agentforge/db';
import { sql } from 'drizzle-orm';
import { listTestRuns, type TestRunView } from './test-runs.ts';

/**
 * The workspace overview: the whole record in a handful of numbers.
 *
 * Every figure is a count over an append-only table or a column the orchestrator owns,
 * so the home screen states what the system decided rather than what an agent claims.
 */

/** States in which nothing moves until a person acts. Mirrors the UI's "wait" tone. */
const AWAITING: readonly SpecState[] = [
  'REQ_AWAITING_CLARIFICATION',
  'REQ_AWAITING_APPROVAL',
  'DESIGN_AWAITING_APPROVAL',
  'TASKS_GENERATED',
];

/** Whether a spec in this state is waiting on a person, the overview's "waiting on you". */
export function awaitsHuman(state: SpecState): boolean {
  return AWAITING.includes(state);
}

const IMPLEMENTING: readonly SpecState[] = ['READY_FOR_IMPLEMENTATION', 'IMPLEMENTING'];

type RefusedCheck = keyof OverviewResponse['gate']['refused'];

/**
 * The first check that refused a run, in the order the gate reports them to the agent,
 * or `null` when the run let the completion through.
 */
export function refusedBy(run: TestRunView): RefusedCheck | null {
  if (!run.passed) return 'tests';
  if (run.proof !== null && !run.proof.failed_before) return 'proof';
  if ((run.secrets?.length ?? 0) > 0) return 'secrets';
  if (run.scope?.blocked === true) return 'scope';
  return null;
}

export function getOverview(db: Db): OverviewResponse {
  const specRows = db
    .select({ id: schema.specs.id, status: schema.specs.status })
    .from(schema.specs)
    .all();

  const approvals = db
    .select({ n: sql<number>`count(*)` })
    .from(schema.approvals)
    .get();

  const taskCounts = db
    .select({
      total: sql<number>`count(*)`,
      verified: sql<number>`coalesce(sum(case when ${schema.tasks.status} = 'completed' then 1 else 0 end), 0)`,
    })
    .from(schema.tasks)
    .get();

  const grounding = db
    .select({
      claims: sql<number>`count(*)`,
      unverified: sql<number>`coalesce(sum(case when ${schema.contextEvidence.verified} = 0 then 1 else 0 end), 0)`,
    })
    .from(schema.contextEvidence)
    .get();

  const spend = db
    .select({ usd: sql<number>`coalesce(sum(${schema.llmCalls.costUsd}), 0)` })
    .from(schema.llmCalls)
    .get();

  const audit = db
    .select({ n: sql<number>`count(*)` })
    .from(schema.auditLog)
    .get();

  const refused: Record<RefusedCheck, number> = { tests: 0, proof: 0, scope: 0, secrets: 0 };
  let runs = 0;
  for (const spec of specRows) {
    for (const run of listTestRuns(db, spec.id)) {
      runs += 1;
      const check = refusedBy(run);
      if (check !== null) refused[check] += 1;
    }
  }

  const claims = grounding?.claims ?? 0;
  const unverified = grounding?.unverified ?? 0;

  return {
    specs: {
      total: specRows.length,
      awaiting_you: specRows.filter((s) => awaitsHuman(s.status)).length,
      implementing: specRows.filter((s) => IMPLEMENTING.includes(s.status)).length,
      done: specRows.filter((s) => s.status === 'DONE').length,
      failed: specRows.filter((s) => s.status === 'FAILED').length,
    },
    // The approvals table has no actor-type column: the decide path admits only a signed-in
    // human, so every row is a person's decision and the non-human count is structurally 0.
    approvals: { human: approvals?.n ?? 0, non_human: 0 },
    tasks: { total: taskCounts?.total ?? 0, verified: taskCounts?.verified ?? 0 },
    gate: { runs, refused },
    grounding: {
      claims,
      unverified,
      unverified_rate: claims === 0 ? 0 : unverified / claims,
    },
    spend_usd: Math.round((spend?.usd ?? 0) * 1e6) / 1e6,
    audit_entries: audit?.n ?? 0,
  };
}
