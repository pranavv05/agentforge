import { afterAll, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ScopeReport, TestProof } from '@agentforge/contract';

/**
 * The two read models added for the redesign: the workspace overview and the evidence
 * bundle. Both are the record restated, so every number and every hash is pinned to the
 * rows that produce it. The database path is set before any import so the singleton
 * points at a temp file.
 */

const dir = mkdtempSync(join(tmpdir(), 'agentforge-overview-'));
process.env['SDD_DB_PATH'] = join(dir, 'overview.db');

const { getDb, closeDb, canonicalize, sha256Hex } = await import('@agentforge/db');
const orchestrator = await import('@agentforge/orchestrator');
const contract = await import('@agentforge/contract');
const helpers = await import('../../../packages/orchestrator/test/helpers.ts');
const overviewRoute = await import('@/app/api/overview/route');
const evidenceRoute = await import('@/app/api/specs/[id]/evidence/route');
const { buildEvidenceBundle, evidenceHash, evidenceFileName } =
  await import('@/lib/evidence-bundle');

const { req, anonReq } = await (await import('./session')).createTestSession(helpers.HUMAN.id);

afterAll(() => {
  closeDb();
  rmSync(dir, { recursive: true, force: true });
});

const db = getDb();
const START = 'c'.repeat(40);

const scope = (blocked: boolean): ScopeReport => ({
  start_commit: START,
  files: [{ path: 'src/a.ts', change: 'modified', in_scope: !blocked, reason: 'x' }],
  blocked,
  mode: 'strict',
});

const proof = (failedBefore: boolean): TestProof => ({
  start_commit: START,
  command: 'npm test',
  exit_code: failedBefore ? 1 : 0,
  after_exit_code: 0,
  failed_before: failedBefore,
  reason: failedBefore ? null : 'already passed',
  output_tail: '',
});

function record(
  specId: string,
  passed: boolean,
  extras: {
    scope?: ScopeReport | null;
    proof?: TestProof | null;
    secrets?: { path: string; line: number; kind: string; preview: string }[] | null;
  } = {},
): void {
  db.transaction((tx) => {
    orchestrator.recordTestRunInTx(tx, {
      specId,
      taskKey: 'TASK-001',
      run: {
        commit: helpers.STUB_COMMIT,
        command: 'npm test',
        exitCode: passed ? 0 : 1,
        passed,
        outputTail: '',
        durationMs: 10,
        scope: null,
        proof: null,
        secrets: null,
      },
      tests: [{ criterionId: 'AC-001', testRef: 'a.test.ts > works' }],
      requestedBy: 'claude-code',
      correlationId: 'run_overview',
      ...extras,
    });
  });
}

describe('GET /api/overview', () => {
  it('refuses a request with no session', async () => {
    const response = await overviewRoute.GET(anonReq('/api/overview'));
    expect(response.status).toBe(401);
  });

  it('is all zeros on an empty database', async () => {
    const response = await overviewRoute.GET(req('/api/overview'));
    expect(response.status).toBe(200);
    const body = contract.OverviewResponseSchema.parse(await response.json());
    expect(body.specs.total).toBe(0);
    expect(body.gate.runs).toBe(0);
    expect(body.grounding.unverified_rate).toBe(0);
  });

  it('counts the record exactly', async () => {
    const waiting = helpers.makeSpec(db);
    helpers.driveTo(db, waiting.id, 'REQ_AWAITING_APPROVAL');
    const building = helpers.makeSpec(db);
    helpers.driveTo(db, building.id, 'IMPLEMENTING');
    helpers.makeSpec(db);

    record(building.id, false);
    record(building.id, true, { proof: proof(false) });
    record(building.id, true, {
      secrets: [{ path: 'a.ts', line: 1, kind: 'aws', preview: 'AKIA' }],
    });
    record(building.id, true, { scope: scope(true), proof: proof(true) });
    record(building.id, true, { scope: scope(false), proof: proof(true) });

    orchestrator.replaceEvidence(db, waiting.id, [
      {
        file: 'a.ts',
        lineStart: 1,
        lineEnd: 2,
        symbol: null,
        claim: 'c',
        relevance: 'r',
        verified: true,
        failureReason: null,
      },
      {
        file: 'b.ts',
        lineStart: 1,
        lineEnd: 2,
        symbol: null,
        claim: 'c',
        relevance: 'r',
        verified: false,
        failureReason: 'file_not_found',
      },
    ]);

    orchestrator.recordLlmCall(db, {
      specId: building.id,
      stage: 'requirements',
      model: 'claude-sonnet-4-5',
      usage: {
        inputTokens: 1000,
        outputTokens: 1000,
        cacheReadInputTokens: 0,
        cacheCreationInputTokens: 0,
      },
      latencyMs: 5,
      fromCassette: false,
      correlationId: 'run_overview',
      reportedCostUsd: 0.25,
    });

    const response = await overviewRoute.GET(req('/api/overview'));
    const body = contract.OverviewResponseSchema.parse(await response.json());

    expect(body.specs).toEqual({ total: 3, awaiting_you: 1, implementing: 1, done: 0, failed: 0 });
    expect(body.gate).toEqual({ runs: 5, refused: { tests: 1, proof: 1, scope: 1, secrets: 1 } });
    expect(body.grounding).toEqual({ claims: 2, unverified: 1, unverified_rate: 0.5 });
    expect(body.spend_usd).toBe(0.25);
    expect(body.approvals.non_human).toBe(0);
    expect(body.approvals.human).toBe(
      orchestrator.listApprovals(db, building.id).length +
        orchestrator.listApprovals(db, waiting.id).length,
    );
    expect(body.tasks.total).toBe(orchestrator.listTasks(db, building.id).length);
    expect(body.audit_entries).toBeGreaterThan(0);
  });

  it('names the first check that refused a run, in the order the agent is told', () => {
    const base = orchestrator.listTestRuns(db, helpers.makeSpec(db).id);
    expect(base).toEqual([]);
    const spec = helpers.makeSpec(db);
    helpers.driveTo(db, spec.id, 'IMPLEMENTING');
    // Fails the tests and the proof: tests is what the agent hears first.
    record(spec.id, false, { proof: proof(false), scope: scope(true) });
    const [run] = orchestrator.listTestRuns(db, spec.id);
    expect(run && orchestrator.refusedBy(run)).toBe('tests');
  });
});

describe('GET /api/specs/:id/evidence', () => {
  it('refuses a request with no session', async () => {
    const spec = helpers.makeSpec(db);
    const response = await evidenceRoute.GET(anonReq(`/api/specs/${spec.id}/evidence`), {
      params: Promise.resolve({ id: spec.id }),
    });
    expect(response.status).toBe(401);
    expect(response.headers.get('content-disposition')).toBeNull();
  });

  it('answers 404 for an unknown spec, with no download header', async () => {
    const response = await evidenceRoute.GET(req('/api/specs/spec_nope/evidence'), {
      params: Promise.resolve({ id: 'spec_nope' }),
    });
    expect(response.status).toBe(404);
    expect(response.headers.get('content-disposition')).toBeNull();
  });

  it('downloads the whole record with a hash anyone can recompute', async () => {
    const spec = helpers.makeSpec(db);
    helpers.driveTo(db, spec.id, 'IMPLEMENTING');
    orchestrator.syncTasks(
      db,
      spec.id,
      contract.TasksProposalSchema.parse(helpers.samplePayload('tasks')),
    );
    record(spec.id, true, { scope: scope(false), proof: proof(true) });

    const response = await evidenceRoute.GET(req(`/api/specs/${spec.id}/evidence`), {
      params: Promise.resolve({ id: spec.id }),
    });
    expect(response.status).toBe(200);
    expect(response.headers.get('content-disposition')).toBe(
      `attachment; filename="agentforge-evidence-${spec.id}.json"`,
    );

    const bundle = contract.EvidenceBundleSchema.parse(await response.json());
    expect(bundle.spec.id).toBe(spec.id);
    expect(bundle.artifacts.map((a) => a.kind).sort()).toEqual(['design', 'requirements', 'tasks']);
    expect(bundle.approvals.length).toBe(3);
    expect(bundle.audit.length).toBe(orchestrator.listAuditEntries(db, spec.id).length);
    expect(bundle.tasks.map((t) => t.task_key)).toContain('TASK-001');
    expect(bundle.gate.tasks.flatMap((t) => t.runs).length).toBe(1);

    // Recompute the hash the way a receiver would: canonical JSON of everything but sha256.
    const { sha256, ...rest } = bundle;
    expect(sha256Hex(canonicalize(rest))).toBe(sha256);
    expect(evidenceHash(bundle)).toBe(sha256);
  });

  it('changes the hash when any field is edited', () => {
    const spec = helpers.makeSpec(db);
    const bundle = buildEvidenceBundle(db, spec.id, new Date('2026-12-21T00:00:00.000Z'));
    const edited = { ...bundle, spec: { ...bundle.spec, title: `${bundle.spec.title}!` } };
    expect(evidenceHash(edited)).not.toBe(bundle.sha256);
  });

  it('is deterministic for a fixed export time', () => {
    const spec = helpers.makeSpec(db);
    const at = new Date('2026-12-21T00:00:00.000Z');
    expect(buildEvidenceBundle(db, spec.id, at).sha256).toBe(
      buildEvidenceBundle(db, spec.id, at).sha256,
    );
  });

  it('keeps the download name free of path characters', () => {
    expect(evidenceFileName('../../etc/passwd')).toBe('agentforge-evidence-etcpasswd.json');
  });
});
