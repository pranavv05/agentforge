import {
  type ArtifactKind,
  type GetSpecGateResponse,
  GetSpecGateResponseSchema,
  ScopeReportSchema,
  type SpecState,
  TestProofSchema,
} from '@agentforge/contract';
import { type Db, parseJsonColumn, schema } from '@agentforge/db';
import { and, asc, desc, eq } from 'drizzle-orm';
import { latestApproval } from './approvals.ts';
import { requireSpecById } from './specs.ts';
import { listTasks } from './tasks.ts';
import { listTestRuns } from './test-runs.ts';

/**
 * The gate, as a reader sees it: which stage the spec is at, who signed each stage off,
 * and, for every task, every test-gate run with its scope report and fail-before proof.
 *
 * This is a read model only. It derives everything from the append-only records
 * (approvals, the audit log and `task_test_runs`), so the screen that shows a check is
 * built from the same rows that made the decision, never from a copy that could disagree.
 */

type StageKey = GetSpecGateResponse['stages'][number]['key'];
type StageState = GetSpecGateResponse['stages'][number]['state'];

/** Where each state sits on the six-stage strip. */
const STAGE_OF: Record<SpecState, StageKey | null> = {
  CREATED: null,
  CONTEXT_SCANNING: 'context',
  CONTEXT_READY: 'context',
  REQ_DRAFTING: 'requirements',
  REQ_AWAITING_CLARIFICATION: 'requirements',
  REQ_AWAITING_APPROVAL: 'requirements',
  REQ_APPROVED: 'design',
  DESIGN_DRAFTING: 'design',
  DESIGN_AWAITING_APPROVAL: 'design',
  DESIGN_APPROVED: 'tasks',
  TASKS_GENERATED: 'tasks',
  READY_FOR_IMPLEMENTATION: 'implement',
  IMPLEMENTING: 'implement',
  DONE: null,
  FAILED: null,
};

const STAGES: readonly { key: StageKey; label: string; artifact: ArtifactKind | null }[] = [
  { key: 'context', label: 'Context', artifact: 'context' },
  { key: 'requirements', label: 'Requirements', artifact: 'requirements' },
  { key: 'design', label: 'Design', artifact: 'design' },
  { key: 'tasks', label: 'Tasks', artifact: 'tasks' },
  { key: 'implement', label: 'Implement', artifact: null },
  { key: 'verified', label: 'Verified', artifact: null },
];

/** The stage a spec failed in, read from the transition that took it to FAILED. */
function failedStage(db: Db, specId: string): StageKey | null {
  const entry = db
    .select({ from: schema.auditLog.fromState })
    .from(schema.auditLog)
    .where(and(eq(schema.auditLog.specId, specId), eq(schema.auditLog.toState, 'FAILED')))
    .orderBy(desc(schema.auditLog.seq))
    .limit(1)
    .all()[0];
  if (entry?.from === undefined || entry.from === null) return 'requirements';
  return STAGE_OF[entry.from] ?? 'requirements';
}

/** The commit each task was claimed at, keyed by task key. */
function startCommits(db: Db, specId: string): ReadonlyMap<string, string | null> {
  const rows = db
    .select({ key: schema.tasks.taskKey, start: schema.tasks.startCommit })
    .from(schema.tasks)
    .where(eq(schema.tasks.specId, specId))
    .orderBy(asc(schema.tasks.taskKey))
    .all();
  return new Map(rows.map((r) => [r.key, r.start]));
}

/** The scope report and proof columns for every run of a spec, keyed by run id. */
function runExtras(
  db: Db,
  specId: string,
): ReadonlyMap<string, { scope: string | null; proof: string | null }> {
  const rows = db
    .select({
      id: schema.taskTestRuns.id,
      scope: schema.taskTestRuns.scopeReport,
      proof: schema.taskTestRuns.proof,
    })
    .from(schema.taskTestRuns)
    .where(eq(schema.taskTestRuns.specId, specId))
    .all();
  return new Map(rows.map((r) => [r.id, { scope: r.scope, proof: r.proof }]));
}

export function getSpecGate(db: Db, specId: string): GetSpecGateResponse {
  const spec = requireSpecById(db, specId);
  const status = spec.status;
  const current: StageKey | null =
    status === 'FAILED'
      ? failedStage(db, specId)
      : status === 'CREATED'
        ? spec.mode === 'brownfield'
          ? 'context'
          : 'requirements'
        : STAGE_OF[status];
  const order = STAGES.map((s) => s.key);
  const currentIndex = current === null ? order.length : order.indexOf(current);

  const stages = STAGES.map((stage, index) => {
    let state: StageState;
    if (stage.key === 'context' && spec.mode === 'greenfield') state = 'skipped';
    else if (status === 'DONE') state = 'done';
    else if (index < currentIndex) state = 'done';
    else if (index === currentIndex) state = status === 'FAILED' ? 'failed' : 'current';
    else state = 'upcoming';

    const approval =
      stage.artifact === null ? undefined : latestApproval(db, specId, stage.artifact);
    const approved = approval?.decision === 'approve' && state === 'done' ? approval : undefined;

    return {
      key: stage.key,
      label: stage.label,
      state,
      approved_by: approved?.actor ?? null,
      approved_at: approved?.createdAt ?? null,
      content_hash: approved?.contentHash ?? null,
    };
  });

  const starts = startCommits(db, specId);
  const extras = runExtras(db, specId);
  const runs = listTestRuns(db, specId);

  const tasks = listTasks(db, specId).map((task) => ({
    task_key: task.task_key,
    title: task.title,
    status: task.status,
    verifies: [...task.verifies],
    start_commit: starts.get(task.task_key) ?? null,
    runs: runs
      .filter((r) => r.task_key === task.task_key)
      .map((r) => {
        const extra = extras.get(r.id);
        return {
          id: r.id,
          task_key: r.task_key,
          commit_sha: r.commit_sha,
          command: r.command,
          exit_code: r.exit_code,
          passed: r.passed,
          duration_ms: r.duration_ms,
          test_refs: r.test_refs.map((t) => ({ ...t })),
          output_tail: r.output_tail,
          requested_by: r.requested_by,
          created_at: r.created_at,
          scope:
            extra?.scope === null || extra?.scope === undefined
              ? null
              : parseJsonColumn(ScopeReportSchema, extra.scope, 'task_test_runs.scope_report'),
          proof:
            extra?.proof === null || extra?.proof === undefined
              ? null
              : parseJsonColumn(TestProofSchema, extra.proof, 'task_test_runs.proof'),
          secrets: r.secrets === null ? null : r.secrets.map((f) => ({ ...f })),
        };
      }),
  }));

  return GetSpecGateResponseSchema.parse({ spec_id: spec.id, status, stages, tasks });
}
