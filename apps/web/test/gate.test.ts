import { afterAll, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type {
  GateRunView,
  GetSpecGateResponse,
  ScopeReport,
  TestProof,
} from '@agentforge/contract';

/**
 * The gate record, end to end: the route the gate pane polls, the read model behind it
 * driven through every stage-strip state, the client-side fetch that validates it, the
 * sentences the screen derives from it, and the markup it renders.
 *
 * The verdict screen is the one place a silently wrong word does real damage — a missing
 * proof rendered as green would be the product lying about its own guarantee — so every
 * verdict sentence is pinned to the record that produces it.
 *
 * The database path is set before any import so the lazily created singleton points at a
 * temp file, not the developer's working database.
 */

const dir = mkdtempSync(join(tmpdir(), 'agentforge-gate-'));
process.env['SDD_DB_PATH'] = join(dir, 'gate.db');

const { getDb, closeDb } = await import('@agentforge/db');
const orchestrator = await import('@agentforge/orchestrator');
const contract = await import('@agentforge/contract');
const helpers = await import('../../../packages/orchestrator/test/helpers.ts');
const gateRoute = await import('@/app/api/specs/[id]/gate/route');
const model = await import('@/components/workspace/gate-model');
const { GateView, runSummary } = await import('@/components/workspace/gate-view');
const { StageStepper, stageNote } = await import('@/components/workspace/stage-stepper');
const { fetchGate } = await import('@/components/workspace/gate-fetch');

const { req, anonReq } = await (await import('./session')).createTestSession(helpers.HUMAN.id);

afterAll(() => {
  closeDb();
  rmSync(dir, { recursive: true, force: true });
});

const db = getDb();

const START = 'c'.repeat(40);

const scope = (overrides: Partial<ScopeReport> = {}): ScopeReport => ({
  start_commit: START,
  files: [{ path: 'src/billing/gst.ts', change: 'modified', in_scope: true, reason: 'In DES-001' }],
  blocked: false,
  mode: 'strict',
  ...overrides,
});

const proof = (failedBefore: boolean): TestProof => ({
  start_commit: START,
  command: 'npx vitest run src/billing/gst.test.ts',
  exit_code: failedBefore ? 1 : 0,
  after_exit_code: 0,
  failed_before: failedBefore,
  reason: failedBefore
    ? null
    : 'the named tests already passed before the change, so they do not test it',
  output_tail: failedBefore ? 'FAIL rejects a missing GSTIN' : 'PASS',
});

async function getGate(id: string): Promise<GetSpecGateResponse> {
  const response = await gateRoute.GET(req(`/api/specs/${id}/gate`), {
    params: Promise.resolve({ id }),
  });
  expect(response.status).toBe(200);
  return contract.GetSpecGateResponseSchema.parse(await response.json());
}

const states = (gate: GetSpecGateResponse): string[] =>
  gate.stages.map((stage) => `${stage.key}:${stage.state}`);

function record(
  specId: string,
  taskKey: string,
  passed: boolean,
  extras: { scope?: ScopeReport | null; proof?: TestProof | null } = {},
): void {
  db.transaction((tx) => {
    orchestrator.recordTestRunInTx(tx, {
      specId,
      taskKey,
      run: {
        commit: helpers.STUB_COMMIT,
        command: 'npm test',
        exitCode: passed ? 0 : 1,
        passed,
        outputTail: passed ? 'all tests passed' : 'FAIL gst.test.ts',
        durationMs: 1234,
        scope: null,
        proof: null,
        secrets: null,
      },
      tests: [
        { criterionId: 'AC-001', testRef: 'src/billing/gst.test.ts > rejects a missing GSTIN' },
      ],
      requestedBy: 'claude-code',
      correlationId: 'run_gate_test',
      ...extras,
    });
  });
}

// --------------------------------------------------------------------------- route

describe('GET /api/specs/:id/gate', () => {
  it('refuses a request with no session', async () => {
    const spec = helpers.makeSpec(db);
    const response = await gateRoute.GET(anonReq(`/api/specs/${spec.id}/gate`), {
      params: Promise.resolve({ id: spec.id }),
    });
    expect(response.status).toBe(401);
  });

  it('answers 404 with the contract error shape for an unknown spec', async () => {
    const response = await gateRoute.GET(req('/api/specs/spec_nope/gate'), {
      params: Promise.resolve({ id: 'spec_nope' }),
    });
    expect(response.status).toBe(404);
    expect(contract.ApiErrorSchema.safeParse(await response.json()).success).toBe(true);
  });

  it('skips context for new code and starts at requirements', async () => {
    const spec = helpers.makeSpec(db);
    expect(states(await getGate(spec.id))).toEqual([
      'context:skipped',
      'requirements:current',
      'design:upcoming',
      'tasks:upcoming',
      'implement:upcoming',
      'verified:upcoming',
    ]);
  });

  it('starts an existing-repo spec at context', async () => {
    const spec = helpers.makeSpec(db, 'brownfield');
    const gate = await getGate(spec.id);
    expect(gate.stages[0]).toMatchObject({ key: 'context', state: 'current' });
  });

  it('names the approver and the bound hash for each approved stage', async () => {
    const spec = helpers.makeSpec(db);
    helpers.driveTo(db, spec.id, 'READY_FOR_IMPLEMENTATION');
    const gate = await getGate(spec.id);
    const requirements = gate.stages.find((stage) => stage.key === 'requirements');
    const head = orchestrator.getHeadArtifact(db, spec.id, 'requirements');

    expect(states(gate).slice(1)).toEqual([
      'requirements:done',
      'design:done',
      'tasks:done',
      'implement:current',
      'verified:upcoming',
    ]);
    expect(requirements?.approved_by).toBe(helpers.HUMAN.id);
    expect(requirements?.content_hash).toBe(head?.contentHash);
    // Implement and Verified have no artifact, so nobody signs them.
    expect(gate.stages[4]?.approved_by).toBeNull();
  });

  it('marks the stage a spec failed in, read from the audit log', async () => {
    const spec = helpers.makeSpec(db);
    helpers.driveTo(db, spec.id, 'DESIGN_DRAFTING');
    const current = orchestrator.getSpec(db, spec.id);
    orchestrator.transition(db, {
      specId: spec.id,
      from: 'DESIGN_DRAFTING',
      to: 'FAILED',
      actor: helpers.ORCHESTRATOR,
      expectedVersion: current?.version ?? 0,
    });

    const gate = await getGate(spec.id);
    expect(gate.stages.find((stage) => stage.state === 'failed')?.key).toBe('design');
    expect(gate.stages.find((stage) => stage.key === 'requirements')?.state).toBe('done');
  });

  it('places a spec that failed before any stage at requirements', async () => {
    const spec = helpers.makeSpec(db);
    orchestrator.transition(db, {
      specId: spec.id,
      from: 'CREATED',
      to: 'FAILED',
      actor: helpers.ORCHESTRATOR,
      expectedVersion: spec.version,
    });
    const gate = await getGate(spec.id);
    expect(gate.stages.find((stage) => stage.state === 'failed')?.key).toBe('requirements');
  });

  it('marks every stage done once the spec is DONE', async () => {
    const greenfield = helpers.makeSpec(db);
    helpers.driveTo(db, greenfield.id, 'DONE');

    const gate = await getGate(greenfield.id);
    expect(gate.status).toBe('DONE');
    expect(gate.stages.filter((stage) => stage.state === 'done')).toHaveLength(5);
    expect(gate.stages[0]?.state).toBe('skipped');
  });

  it('returns every run per task with its scope report and fail-before proof', async () => {
    const spec = helpers.makeSpec(db);
    helpers.driveTo(db, spec.id, 'READY_FOR_IMPLEMENTATION');
    orchestrator.syncTasks(
      db,
      spec.id,
      contract.TasksProposalSchema.parse(helpers.samplePayload('tasks')),
    );

    record(spec.id, 'TASK-001', false);
    record(spec.id, 'TASK-001', true, { scope: scope(), proof: proof(true) });

    const gate = await getGate(spec.id);
    const task = gate.tasks[0];

    expect(task?.task_key).toBe('TASK-001');
    expect(task?.verifies).toEqual(['AC-001']);
    expect(task?.runs).toHaveLength(2);
    expect(task?.runs[0]?.scope).toBeNull();
    expect(task?.runs[0]?.proof).toBeNull();
    expect(task?.runs[1]?.scope?.files[0]?.path).toBe('src/billing/gst.ts');
    expect(task?.runs[1]?.proof?.failed_before).toBe(true);
    expect(task?.runs[1]?.test_refs[0]?.criterion_id).toBe('AC-001');
  });
});

// --------------------------------------------------------------------------- fetch

describe('fetchGate', () => {
  const ok: GetSpecGateResponse = {
    spec_id: 'spec_x',
    status: 'CREATED',
    stages: [],
    tasks: [],
  };

  const answer =
    (status: number, body: unknown): typeof globalThis.fetch =>
    () =>
      Promise.resolve(new Response(JSON.stringify(body), { status }));

  it('parses a valid answer and asks the documented route', async () => {
    let asked = '';
    const spy: typeof globalThis.fetch = (input) => {
      asked = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      return Promise.resolve(new Response(JSON.stringify(ok), { status: 200 }));
    };
    await expect(fetchGate('spec_x', spy)).resolves.toEqual(ok);
    expect(asked).toBe('/api/specs/spec_x/gate');
  });

  it('turns an error answer into the server’s own error code', async () => {
    const body = {
      error: { code: 'NOT_FOUND', message: 'no spec', details: null, correlation_id: 'run_1' },
    };
    await expect(fetchGate('spec_x', answer(404, body))).rejects.toMatchObject({
      code: 'NOT_FOUND',
      correlationId: 'run_1',
    });
  });

  it('reports an unrecognised error answer as INTERNAL', async () => {
    await expect(fetchGate('spec_x', answer(502, { oops: true }))).rejects.toMatchObject({
      code: 'INTERNAL',
    });
  });

  it('refuses a 200 that does not match the contract, rather than rendering a guess', async () => {
    await expect(
      fetchGate('spec_x', answer(200, { ...ok, tasks: [{ task_key: 'TASK-001' }] })),
    ).rejects.toBeInstanceOf(contract.ContractViolationError);
  });

  it('reports an unreadable body instead of an empty gate', async () => {
    const broken: typeof globalThis.fetch = () =>
      Promise.resolve(new Response('<html>', { status: 200 }));
    await expect(fetchGate('spec_x', broken)).rejects.toMatchObject({ code: 'INTERNAL' });
  });
});

// --------------------------------------------------------------------------- model

const run = (overrides: Partial<GateRunView> = {}): GateRunView => ({
  id: 'tst_1',
  task_key: 'TASK-001',
  commit_sha: 'ab'.repeat(20),
  command: 'npm test',
  exit_code: 0,
  passed: true,
  duration_ms: 4200,
  test_refs: [{ criterion_id: 'AC-001', test_ref: 'test/a.test.ts > does a thing' }],
  output_tail: 'Tests 12 passed',
  requested_by: 'claude-code',
  created_at: '2026-12-20T10:00:00.000Z',
  scope: null,
  proof: null,
  secrets: null,
  ...overrides,
});

describe('the gate model', () => {
  it('formats durations and timestamps deterministically', () => {
    expect(model.formatDuration(850)).toBe('850 ms');
    expect(model.formatDuration(4200)).toBe('4.2 s');
    expect(model.formatDuration(125_000)).toBe('2 min 05 s');
    expect(model.formatTimestamp('2026-12-20T04:03:00.000Z')).toBe('2026-12-20 04:03 UTC');
    expect(model.formatTimestamp('not a date')).toBe('not a date');
  });

  it('says the tests passed at the first twelve characters of the commit', () => {
    const check = model.testsCheck(run());
    expect(check.verdict).toBe('pass');
    expect(check.headline).toBe(`Tests passed at ${'ab'.repeat(6)}`);
    expect(check.evidence).toEqual(['npm test', 'exit 0', '4.2 s']);
  });

  it('distinguishes a failing suite from one stopped before it exited', () => {
    expect(model.testsCheck(run({ passed: false, exit_code: 1 })).headline).toMatch(
      /^Tests failed/,
    );
    const killed = model.testsCheck(run({ passed: false, exit_code: null }));
    expect(killed.verdict).toBe('fail');
    expect(killed.headline).toMatch(/stopped before finishing/);
    expect(killed.evidence).toContain('stopped before exit');
  });

  it('reads the fail-before proof three ways, and never calls a missing one green', () => {
    expect(model.proofCheck(proof(true))).toMatchObject({
      verdict: 'pass',
      headline: 'The named tests failed before the change and pass after it, so they test it',
    });
    expect(model.proofCheck(proof(false))).toMatchObject({
      verdict: 'fail',
      headline:
        'Not proven: the named tests already passed before the change, so they do not test it',
    });
    expect(model.proofCheck(null)).toMatchObject({ verdict: 'none', evidence: [] });
  });

  it('reads the scope report: in scope, out but recorded, blocked, empty, unchecked', () => {
    expect(model.scopeCheck(scope()).verdict).toBe('pass');
    expect(model.scopeCheck(scope()).headline).toBe(
      "All 1 file changed stayed inside the task's scope",
    );

    const outside = {
      path: 'src/auth/session.ts',
      change: 'modified' as const,
      in_scope: false,
      reason: 'Not in this task',
    };
    const warn = model.scopeCheck(scope({ mode: 'warn', files: [outside] }));
    expect(warn).toMatchObject({ verdict: 'warn' });
    expect(warn.headline).toMatch(/recorded but not refused/);

    const blocked = model.scopeCheck(scope({ blocked: true, files: [outside, outside] }));
    expect(blocked.verdict).toBe('fail');
    expect(blocked.headline).toMatch(/^2 files outside the task's scope, so the completion/);

    expect(model.scopeCheck(scope({ files: [] })).verdict).toBe('warn');
    expect(model.scopeCheck(null).verdict).toBe('none');
  });

  it('rolls a run up to its worst check, and leaves unchecked rows out of it', () => {
    expect(model.runVerdict(run())).toBe('pass');
    expect(model.runVerdict(run({ proof: proof(false) }))).toBe('fail');
    expect(model.runVerdict(run({ scope: scope({ files: [] }) }))).toBe('warn');
    expect(runSummary(model.runChecks(run()))).toBe('Green · 3 not checked');
    expect(
      runSummary(model.runChecks(run({ scope: scope(), proof: proof(true), secrets: [] }))),
    ).toBe('All checks green');
    const leaked = run({
      secrets: [{ path: 'src/config.ts', line: 3, kind: 'AWS access key id', preview: 'AKIA…' }],
    });
    expect(model.runVerdict(leaked)).toBe('fail');
    expect(model.secretsCheck(leaked.secrets).evidence).toEqual([
      'src/config.ts:3 AWS access key id (AKIA…)',
    ]);
    expect(runSummary(model.runChecks(run({ passed: false, exit_code: 1 })))).toBe(
      'Failed · tests at the commit',
    );
    expect(runSummary(model.runChecks(run({ scope: scope({ files: [] }) })))).toMatch(
      /^Passed with a warning · scope/,
    );
  });

  it('orders runs newest first, breaking ties by the order they were recorded', () => {
    // Ids are not ordered: tst_z was recorded before tst_b in the same millisecond.
    const order = model
      .newestFirst([
        run({ id: 'tst_a', created_at: '2026-12-20T10:00:00.000Z' }),
        run({ id: 'tst_z', created_at: '2026-12-20T11:00:00.000Z' }),
        run({ id: 'tst_b', created_at: '2026-12-20T11:00:00.000Z' }),
      ])
      .map((r) => r.id);
    expect(order).toEqual(['tst_b', 'tst_z', 'tst_a']);
  });

  it('summarises verified tasks and failed runs', () => {
    const summary = model.summarise([
      {
        task_key: 'TASK-001',
        title: 'A',
        status: 'completed',
        verifies: [],
        start_commit: null,
        runs: [run({ passed: false, exit_code: 1 }), run()],
      },
      {
        task_key: 'TASK-002',
        title: 'B',
        status: 'pending',
        verifies: [],
        start_commit: null,
        runs: [],
      },
    ]);
    expect(summary).toEqual({ tasks: 2, verified: 1, runs: 2, failed: 1 });
  });

  it('labels every task status and verdict', () => {
    for (const status of contract.TASK_STATUSES) {
      expect(model.taskLabel(status).length).toBeGreaterThan(0);
      expect(['pass', 'fail', 'warn', 'none']).toContain(model.taskVerdict(status));
    }
    expect(model.verdictWord('pass')).toBe('passed');
    expect(model.verdictWord('fail')).toBe('failed');
    expect(model.verdictWord('warn')).toBe('warning');
    expect(model.verdictWord('none')).toBe('not checked');
  });

  it('splits a test reference into its file and its test name', () => {
    expect(model.splitTestRef('a.test.ts > does it')).toEqual({
      file: 'a.test.ts',
      name: 'does it',
    });
    expect(model.splitTestRef('a.test.ts')).toEqual({ file: 'a.test.ts', name: null });
  });
});

// --------------------------------------------------------------------------- markup

describe('the gate record markup', () => {
  const task = {
    task_key: 'TASK-001',
    title: 'Add the validator',
    status: 'completed' as const,
    verifies: ['AC-001'],
    start_commit: START,
    runs: [
      run({ id: 'tst_old', passed: false, exit_code: 1, created_at: '2026-12-20T09:00:00.000Z' }),
      run({
        id: 'tst_new',
        created_at: '2026-12-20T10:00:00.000Z',
        scope: scope({
          files: [
            { path: 'src/billing/gst.ts', change: 'modified', in_scope: true, reason: 'DES-001' },
            { path: 'src/auth/x.ts', change: 'added', in_scope: false, reason: 'Not this task' },
          ],
          mode: 'warn',
        }),
        proof: proof(true),
      }),
    ],
  };

  const html = renderToStaticMarkup(createElement(GateView, { tasks: [task] }));

  it('shows the newest run first, open, and keeps the failed one below it', () => {
    const newest = html.indexOf('Run 2');
    const oldest = html.indexOf('Run 1');
    expect(newest).toBeGreaterThan(-1);
    expect(oldest).toBeGreaterThan(newest);
    expect(html.match(/<details class="grun[^"]*" open="">/g)).toHaveLength(1);
  });

  it('writes every verdict as a word, not only as colour', () => {
    const said = (label: string, word: string): RegExp =>
      new RegExp(`${label}</span><span class="visually-hidden">: ${word}\\. `);
    expect(html).toMatch(said('Tests at the commit', 'passed'));
    expect(html).toMatch(said('Tests at the commit', 'failed'));
    expect(html).toMatch(said('Fail-before proof', 'not checked'));
    expect(html).toMatch(said('Scope', 'warning'));
    expect(html).toContain('out of scope');
  });

  it('maps each criterion to its test', () => {
    expect(html).toContain('AC-001');
    expect(html).toContain('does a thing');
  });

  it('keeps heading levels in order inside the pane', () => {
    const levels = [...html.matchAll(/<h([1-6])/g)].map((m) => Number(m[1]));
    expect(levels[0]).toBe(2);
    for (let i = 1; i < levels.length; i += 1) {
      expect((levels[i] ?? 0) - (levels[i - 1] ?? 0)).toBeLessThanOrEqual(1);
    }
  });

  it('says plainly when there are no tasks, and when a task has no run', () => {
    expect(renderToStaticMarkup(createElement(GateView, { tasks: [] }))).toContain('No tasks yet');
    const idle = renderToStaticMarkup(
      createElement(GateView, { tasks: [{ ...task, status: 'pending', runs: [] }] }),
    );
    expect(idle).toContain('No gate run yet');
  });
});

describe('the stage strip markup', () => {
  const stages: GetSpecGateResponse['stages'] = [
    {
      key: 'context',
      label: 'Context',
      state: 'skipped',
      approved_by: null,
      approved_at: null,
      content_hash: null,
    },
    {
      key: 'requirements',
      label: 'Requirements',
      state: 'done',
      approved_by: 'reviewer@example.com',
      approved_at: '2026-12-20T10:00:00.000Z',
      content_hash: 'f'.repeat(64),
    },
    {
      key: 'design',
      label: 'Design',
      state: 'current',
      approved_by: null,
      approved_at: null,
      content_hash: null,
    },
    {
      key: 'tasks',
      label: 'Tasks',
      state: 'upcoming',
      approved_by: null,
      approved_at: null,
      content_hash: null,
    },
    {
      key: 'implement',
      label: 'Implement',
      state: 'upcoming',
      approved_by: null,
      approved_at: null,
      content_hash: null,
    },
    {
      key: 'verified',
      label: 'Verified',
      state: 'upcoming',
      approved_by: null,
      approved_at: null,
      content_hash: null,
    },
  ];

  const html = renderToStaticMarkup(
    createElement(StageStepper, {
      specId: 'spec_x',
      stages,
      available: new Set(['requirements', 'design'] as const),
      awaiting: true,
      currentLabel: 'Design to review',
    }),
  );

  it('shows who approved a done stage and the first twelve characters of its hash', () => {
    expect(html).toContain('Approved by reviewer@example.com');
    // Twelve on screen; the full value only in the title, for copying and hovering.
    expect(html).toContain(`</span>${'f'.repeat(12)}</code>`);
    expect(html).toContain(`title="${'f'.repeat(64)}"`);
  });

  it('marks the current stage for assistive technology and in amber when it waits on a person', () => {
    expect(html).toMatch(/<li class="step step--wait" aria-current="step">/);
    expect(html).toContain('Design to review');
  });

  it('links only the stages that have something behind them', () => {
    expect(html).toContain('href="/workspace/spec_x?doc=requirements"');
    expect(html).toContain('href="/workspace/spec_x?doc=design"');
    expect(html).not.toContain('doc=tasks');
    expect(html).not.toContain('doc=gate');
  });

  it('words every state', () => {
    const base = stages[0];
    if (base === undefined) throw new Error('fixture');
    expect(stageNote({ ...base, state: 'done' }, '')).toBe('Done');
    expect(stageNote({ ...base, state: 'upcoming' }, '')).toBe('Not yet');
    expect(stageNote({ ...base, state: 'skipped' }, '')).toBe('Not needed for new code');
    expect(stageNote({ ...base, state: 'failed' }, '')).toBe('Failed here');
    expect(stageNote({ ...base, state: 'current' }, 'Drafting')).toBe('Drafting');
  });
});
