import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { TasksProposalSchema, type AgentForgeError } from '@agentforge/contract';
import type { Db } from '@agentforge/db';
import {
  blockTask,
  completeTask,
  getSpec,
  getTask,
  listAuditEntries,
  listTasks,
  nextAvailableTask,
  listTestRuns,
  startTask,
  syncTasks,
  testRefsForSpec,
  type TestGate,
  type TestRef,
} from '../src/index.ts';
import {
  AGENT,
  STUB_COMMIT,
  driveTo,
  makeSpec,
  makeTestDb,
  stubGate,
  type TestDb,
} from './helpers.ts';

/**
 * Claiming, completing and blocking tasks.
 *
 * The implementing agent is the least reliable participant in this system and the one
 * with the most incentive to proceed, so everything it could get wrong is checked here
 * rather than trusted to it. These tests drive each of those checks to failure.
 */

let ctx: TestDb;
let db: Db;

const EVIDENCE =
  'Added validateGstFields in src/billing/gst.ts; six unit tests in gst.test.ts cover each ' +
  'mandatory field and AC-001 passes.';

const tasks = TasksProposalSchema.parse({
  implementation_order_rationale: 'Validator first, then the serialiser, then the wiring.',
  tasks: [
    {
      id: 'TASK-001',
      title: 'Add the validator',
      description: 'Validate the mandatory fields.',
      status: 'pending',
      requirement_ids: ['REQ-001'],
      design_section_ids: [],
      source_refs: [],
      verifies: ['AC-001'],
      depends_on: [],
    },
    {
      id: 'TASK-002',
      title: 'Add the serialiser',
      description: 'Map onto the GST schema.',
      status: 'pending',
      requirement_ids: ['REQ-001'],
      design_section_ids: [],
      source_refs: [],
      verifies: ['AC-001'],
      depends_on: ['TASK-001'],
    },
  ],
});

function current(specId: string) {
  const spec = getSpec(db, specId);
  if (spec === undefined) throw new Error('spec vanished');
  return spec;
}

/** A spec released for implementation, with task rows materialised. */
function released(): string {
  const spec = makeSpec(db);
  driveTo(db, spec.id, 'READY_FOR_IMPLEMENTATION');
  syncTasks(db, spec.id, tasks);
  return spec.id;
}

const claim = (specId: string, taskKey: string) =>
  startTask(db, {
    specId,
    taskKey,
    actor: AGENT,
    expectedVersion: current(specId).version,
  });

/** Both tasks verify AC-001, so this mapping covers either. */
const TESTS = [
  { criterionId: 'AC-001', testRef: 'src/billing/gst.test.ts > rejects a missing GSTIN' },
];

const finish = (
  specId: string,
  taskKey: string,
  evidence = EVIDENCE,
  gate: TestGate = stubGate(),
  tests: readonly TestRef[] = TESTS,
) =>
  completeTask(db, {
    specId,
    taskKey,
    evidence,
    actor: AGENT,
    expectedVersion: current(specId).version,
    commit: STUB_COMMIT,
    tests,
    gate,
  });

beforeEach(() => {
  ctx = makeTestDb();
  db = ctx.db;
});

afterEach(() => {
  ctx.cleanup();
});

describe('startTask', () => {
  it('claims a task and moves the spec to IMPLEMENTING', () => {
    const specId = released();
    const task = claim(specId, 'TASK-001');

    expect(task.status).toBe('in_progress');
    expect(task.started_at).not.toBeNull();
    expect(current(specId).status).toBe('IMPLEMENTING');
  });

  it('credits the transition to the orchestrator and records the requester', () => {
    const specId = released();
    claim(specId, 'TASK-001');

    // An agent requests; the orchestrator moves the spec. Widening the transition table
    // to admit `agent` here would erode the property the audit log exists for.
    const entry = listAuditEntries(db, specId).at(-1);
    expect(entry?.toState).toBe('IMPLEMENTING');
    expect(entry?.actorType).toBe('orchestrator');
    expect(JSON.parse(entry?.payload ?? 'null')).toMatchObject({ requested_by: AGENT.id });
  });

  it('does not transition again when already IMPLEMENTING', () => {
    const specId = released();
    claim(specId, 'TASK-001');
    finish(specId, 'TASK-001');

    const before = listAuditEntries(db, specId).length;
    claim(specId, 'TASK-002');
    expect(listAuditEntries(db, specId)).toHaveLength(before);
  });

  it('refuses a task with incomplete dependencies', () => {
    const specId = released();
    try {
      claim(specId, 'TASK-002');
      throw new Error('expected the dependency check to refuse');
    } catch (error) {
      const e = error as AgentForgeError;
      expect(e.code).toBe('PRECONDITION_FAILED');
      expect(e.message).toContain('TASK-001');
    }
  });

  it('refuses a second task while one is in progress', () => {
    const specId = released();
    claim(specId, 'TASK-001');

    // A change spanning two tasks cannot be reviewed as a unit.
    expect(() => claim(specId, 'TASK-002')).toThrow(/already in progress/);
  });

  it('is idempotent when the same task is re-claimed', () => {
    const specId = released();
    const first = claim(specId, 'TASK-001');
    const again = claim(specId, 'TASK-001');

    // A reconnecting session resumes rather than being told it is stuck.
    expect(again.status).toBe('in_progress');
    expect(again.started_at).toBe(first.started_at);
  });

  it('refuses a task that is already complete', () => {
    const specId = released();
    claim(specId, 'TASK-001');
    finish(specId, 'TASK-001');

    expect(() => claim(specId, 'TASK-001')).toThrow(/is completed, so it cannot be started/);
  });

  it('refuses a blocked task', () => {
    const specId = released();
    blockTask(db, { specId, taskKey: 'TASK-001', reason: 'upstream API is unavailable' });

    expect(() => claim(specId, 'TASK-001')).toThrow(/is blocked, so it cannot be started/);
  });

  it('refuses an unknown task', () => {
    const specId = released();
    try {
      claim(specId, 'TASK-999');
      throw new Error('expected NOT_FOUND');
    } catch (error) {
      expect((error as AgentForgeError).code).toBe('NOT_FOUND');
    }
  });

  it('refuses to start before the spec is released', () => {
    const spec = makeSpec(db);
    driveTo(db, spec.id, 'TASKS_GENERATED');
    syncTasks(db, spec.id, tasks);

    try {
      claim(spec.id, 'TASK-001');
      throw new Error('expected a precondition failure');
    } catch (error) {
      const e = error as AgentForgeError;
      expect(e.code).toBe('PRECONDITION_FAILED');
      expect(e.message).toContain('READY_FOR_IMPLEMENTATION');
    }
  });
});

describe('completeTask', () => {
  it('records completion with evidence', () => {
    const specId = released();
    claim(specId, 'TASK-001');

    const result = finish(specId, 'TASK-001');

    expect(result.task.status).toBe('completed');
    expect(result.task.completion_evidence).toBe(EVIDENCE);
    expect(result.remaining).toBe(1);
    expect(result.specCompleted).toBe(false);
    expect(getTask(db, specId, 'TASK-001')?.completed_at).not.toBeNull();
  });

  it('unblocks the dependent task', () => {
    const specId = released();
    claim(specId, 'TASK-001');
    finish(specId, 'TASK-001');

    expect(nextAvailableTask(db, specId)?.task_key).toBe('TASK-002');
  });

  it('moves the spec to DONE when the last task completes', () => {
    const specId = released();
    for (const key of ['TASK-001', 'TASK-002']) {
      claim(specId, key);
      const result = finish(specId, key);
      if (key === 'TASK-002') {
        expect(result.specCompleted).toBe(true);
        expect(result.remaining).toBe(0);
      }
    }

    expect(current(specId).status).toBe('DONE');
    const entry = listAuditEntries(db, specId).at(-1);
    expect(entry?.toState).toBe('DONE');
    expect(entry?.actorType).toBe('orchestrator');
  });

  it('rejects empty evidence', () => {
    const specId = released();
    claim(specId, 'TASK-001');

    // A completed task with no account of what changed is an assertion, not a record.
    for (const evidence of ['', '   ', '\n\t']) {
      expect(() => finish(specId, 'TASK-001', evidence)).toThrow(/must not be empty/);
    }
  });

  it('is idempotent when the same task is completed twice', () => {
    const specId = released();
    claim(specId, 'TASK-001');
    finish(specId, 'TASK-001');

    const again = finish(specId, 'TASK-001');
    expect(again.task.status).toBe('completed');
    expect(again.specCompleted).toBe(false);
    // Still one outstanding task; a retry is not a second completion.
    expect(again.remaining).toBe(1);
  });

  it('refuses a task that was never started', () => {
    const specId = released();
    claim(specId, 'TASK-001');

    expect(() => finish(specId, 'TASK-002')).toThrow(/must be started before it can be completed/);
  });

  it('refuses an unknown task', () => {
    const specId = released();
    claim(specId, 'TASK-001');

    try {
      finish(specId, 'TASK-999');
      throw new Error('expected NOT_FOUND');
    } catch (error) {
      expect((error as AgentForgeError).code).toBe('NOT_FOUND');
    }
  });

  it('refuses to complete while the spec is not IMPLEMENTING', () => {
    const specId = released();

    try {
      finish(specId, 'TASK-001');
      throw new Error('expected a precondition failure');
    } catch (error) {
      const e = error as AgentForgeError;
      expect(e.code).toBe('PRECONDITION_FAILED');
      expect(e.message).toContain('IMPLEMENTING');
    }
  });
});

describe('the test gate on completeTask', () => {
  /** Asserts a call is refused, and returns the error for closer inspection. */
  const refused = (fn: () => unknown): AgentForgeError => {
    try {
      fn();
    } catch (error) {
      return error as AgentForgeError;
    }
    throw new Error('expected the completion to be refused');
  };

  it('refuses a completion whose tests fail, and leaves the task in progress', () => {
    const specId = released();
    claim(specId, 'TASK-001');

    const error = refused(() =>
      finish(specId, 'TASK-001', EVIDENCE, stubGate({ passed: false, output: 'FAIL AC-001' })),
    );

    // The agent said it was done; the tests said otherwise, and the tests win.
    expect(error.code).toBe('PRECONDITION_FAILED');
    expect(error.message).toContain('test gate refused TASK-001');
    expect(error.message).toContain('FAIL AC-001');
    expect(getTask(db, specId, 'TASK-001')?.status).toBe('in_progress');
    expect(getTask(db, specId, 'TASK-001')?.completion_evidence).toBeNull();
    expect(nextAvailableTask(db, specId)?.task_key).toBe('TASK-001');
  });

  it('keeps the failed run on the record, beside the passing one that followed', () => {
    const specId = released();
    claim(specId, 'TASK-001');

    refused(() => finish(specId, 'TASK-001', EVIDENCE, stubGate({ passed: false })));
    finish(specId, 'TASK-001');

    const runs = listTestRuns(db, specId, 'TASK-001');
    expect(runs.map((r) => r.passed)).toEqual([false, true]);
    expect(runs[0]?.commit_sha).toBe(STUB_COMMIT);
    expect(runs[0]?.test_refs).toEqual([{ criterion_id: 'AC-001', test_ref: TESTS[0]?.testRef }]);
    expect(runs[1]?.requested_by).toBe(AGENT.id);
  });

  it('does not let the last task move the spec to DONE on a failing run', () => {
    const specId = released();
    claim(specId, 'TASK-001');
    finish(specId, 'TASK-001');
    claim(specId, 'TASK-002');

    refused(() => finish(specId, 'TASK-002', EVIDENCE, stubGate({ passed: false })));

    expect(current(specId).status).toBe('IMPLEMENTING');
    expect(listAuditEntries(db, specId).at(-1)?.toState).not.toBe('DONE');
  });

  it('records the commit on the DONE transition', () => {
    const specId = released();
    for (const key of ['TASK-001', 'TASK-002']) {
      claim(specId, key);
      finish(specId, key);
    }

    const entry = listAuditEntries(db, specId).at(-1);
    expect(entry?.toState).toBe('DONE');
    expect(JSON.parse(entry?.payload ?? 'null')).toMatchObject({ commit: STUB_COMMIT });
  });

  it('refuses when a criterion the task verifies has no test', () => {
    const specId = released();
    claim(specId, 'TASK-001');
    const gate = stubGate();

    const error = refused(() => finish(specId, 'TASK-001', EVIDENCE, gate, []));

    expect(error.code).toBe('VALIDATION_FAILED');
    expect(error.message).toContain('no test was named for AC-001');
    // Refused before any test ran: there is nothing to run the suite for.
    expect(gate.requests).toHaveLength(0);
    expect(listTestRuns(db, specId)).toHaveLength(0);
  });

  it('refuses a test named for a criterion the task does not verify', () => {
    const specId = released();
    claim(specId, 'TASK-001');

    const error = refused(() =>
      finish(specId, 'TASK-001', EVIDENCE, stubGate(), [
        ...TESTS,
        { criterionId: 'AC-099', testRef: 'src/padding.test.ts' },
      ]),
    );
    expect(error.message).toContain('does not verify AC-099');
  });

  it('refuses two tests for one criterion', () => {
    const specId = released();
    claim(specId, 'TASK-001');

    const error = refused(() =>
      finish(specId, 'TASK-001', EVIDENCE, stubGate(), [
        ...TESTS,
        { criterionId: 'AC-001', testRef: 'src/other.test.ts' },
      ]),
    );
    expect(error.message).toContain('repeated: AC-001');
  });

  it('propagates a gate that cannot check the request, and records nothing', () => {
    const specId = released();
    claim(specId, 'TASK-001');
    const gate: TestGate = {
      verify: () => {
        throw new Error('the working tree has uncommitted changes');
      },
    };

    expect(() => finish(specId, 'TASK-001', EVIDENCE, gate)).toThrow(/uncommitted/);
    expect(listTestRuns(db, specId)).toHaveLength(0);
    expect(getTask(db, specId, 'TASK-001')?.status).toBe('in_progress');
  });

  it('does not re-run the suite for a replayed completion', () => {
    const specId = released();
    claim(specId, 'TASK-001');
    finish(specId, 'TASK-001');

    const gate = stubGate();
    const again = finish(specId, 'TASK-001', EVIDENCE, gate);
    expect(again.testRun).toBeNull();
    expect(gate.requests).toHaveLength(0);
  });

  it('feeds only passing runs to the trace matrix, with their commit', () => {
    const specId = released();
    claim(specId, 'TASK-001');

    refused(() => finish(specId, 'TASK-001', EVIDENCE, stubGate({ passed: false })));
    expect(testRefsForSpec(db, specId).size).toBe(0);

    finish(specId, 'TASK-001');
    expect(testRefsForSpec(db, specId).get('AC-001')).toBe(
      `${TESTS[0]?.testRef ?? ''} @ ${STUB_COMMIT.slice(0, 12)}`,
    );
  });

  it('makes a recorded run impossible to edit or delete while the spec exists', () => {
    const specId = released();
    claim(specId, 'TASK-001');
    refused(() => finish(specId, 'TASK-001', EVIDENCE, stubGate({ passed: false })));

    // The point of keeping a failed run is that it cannot be tidied away afterwards.
    expect(() => db.$client.prepare('UPDATE task_test_runs SET passed = 1').run()).toThrow(
      /append-only/,
    );
    expect(() => db.$client.prepare('DELETE FROM task_test_runs').run()).toThrow(/append-only/);
    expect(listTestRuns(db, specId)).toHaveLength(1);
  });
});

describe('blockTask', () => {
  it('marks a task blocked with its reason', () => {
    const specId = released();
    const task = blockTask(db, {
      specId,
      taskKey: 'TASK-001',
      reason: 'The upstream GST schema endpoint is unreachable.',
    });

    expect(task.status).toBe('blocked');
    expect(task.completion_evidence).toContain('unreachable');
    expect(getTask(db, specId, 'TASK-001')?.status).toBe('blocked');
  });

  it('makes the remaining work unstartable rather than silently skipped', () => {
    const specId = released();
    blockTask(db, { specId, taskKey: 'TASK-001', reason: 'blocked on an upstream fix' });

    // TASK-002 depends on the blocked task, so there is genuinely nothing to pick up —
    // and that is reported rather than looking like completion.
    expect(nextAvailableTask(db, specId)).toBeUndefined();
    expect(listTasks(db, specId).filter((t) => t.status === 'blocked')).toHaveLength(1);
  });

  it('requires a reason', () => {
    const specId = released();
    for (const reason of ['', '  ']) {
      expect(() => blockTask(db, { specId, taskKey: 'TASK-001', reason })).toThrow(
        /a blocking reason must be given/,
      );
    }
  });

  it('refuses to block a completed task', () => {
    const specId = released();
    claim(specId, 'TASK-001');
    finish(specId, 'TASK-001');

    expect(() => blockTask(db, { specId, taskKey: 'TASK-001', reason: 'changed my mind' })).toThrow(
      /already complete/,
    );
  });

  it('refuses an unknown task', () => {
    const specId = released();
    try {
      blockTask(db, { specId, taskKey: 'TASK-404', reason: 'nope' });
      throw new Error('expected NOT_FOUND');
    } catch (error) {
      expect((error as AgentForgeError).code).toBe('NOT_FOUND');
    }
  });

  it('can block an in-progress task', () => {
    const specId = released();
    claim(specId, 'TASK-001');

    const task = blockTask(db, {
      specId,
      taskKey: 'TASK-001',
      reason: 'The acceptance criterion is ambiguous; needs a human decision.',
    });
    expect(task.status).toBe('blocked');
    // The spec stays IMPLEMENTING: the run is stuck, not finished.
    expect(current(specId).status).toBe('IMPLEMENTING');
  });
});

describe('the implementation phase end to end', () => {
  it('runs release to DONE with a full audit trail', () => {
    const specId = released();

    claim(specId, 'TASK-001');
    finish(specId, 'TASK-001');
    claim(specId, 'TASK-002');
    finish(specId, 'TASK-002');

    expect(current(specId).status).toBe('DONE');

    const states = listAuditEntries(db, specId).map((e) => e.toState);
    expect(states.at(-2)).toBe('IMPLEMENTING');
    expect(states.at(-1)).toBe('DONE');

    // Every completed task carries evidence; that is what a reviewer reads later.
    for (const task of listTasks(db, specId)) {
      expect(task.status).toBe('completed');
      expect(task.completion_evidence?.length ?? 0).toBeGreaterThan(20);
    }

    // And nothing can be started afterwards, because DONE is terminal.
    expect(() => claim(specId, 'TASK-001')).toThrow();
  });
});

describe('scope and fail-before proof on completeTask', () => {
  const START = 'c'.repeat(40);

  const refused = (fn: () => unknown): AgentForgeError => {
    try {
      fn();
    } catch (error) {
      return error as AgentForgeError;
    }
    throw new Error('expected the completion to be refused');
  };

  const claimAt = (specId: string, taskKey: string, startCommit: string | null) =>
    startTask(db, {
      specId,
      taskKey,
      actor: AGENT,
      expectedVersion: current(specId).version,
      startCommit,
    });

  const proof = (failedBefore: boolean) => ({
    start_commit: START,
    command: 'npm test -- src/billing/gst.test.ts',
    exit_code: failedBefore ? 1 : 0,
    after_exit_code: 0,
    failed_before: failedBefore,
    reason: failedBefore
      ? null
      : 'the named tests already passed before the change, so they do not test it',
    output_tail: failedBefore ? 'FAIL' : 'PASS',
  });

  it('hands the gate the start commit recorded at claim time', () => {
    const specId = released();
    claimAt(specId, 'TASK-001', START);
    const gate = stubGate();
    finish(specId, 'TASK-001', EVIDENCE, gate);
    expect(gate.requests[0]?.startCommit).toBe(START);
    expect(gate.requests[0]?.citedFiles).toEqual([]);
  });

  it('passes a null start commit for a task claimed outside git', () => {
    const specId = released();
    claimAt(specId, 'TASK-001', null);
    const gate = stubGate();
    finish(specId, 'TASK-001', EVIDENCE, gate);
    expect(gate.requests[0]?.startCommit).toBeNull();
  });

  it('refuses when the named tests already passed before the change, and keeps the run', () => {
    const specId = released();
    claimAt(specId, 'TASK-001', START);

    const error = refused(() =>
      finish(specId, 'TASK-001', EVIDENCE, stubGate({ passed: true, proof: proof(false) })),
    );

    expect(error.code).toBe('PRECONDITION_FAILED');
    expect(error.message).toContain('fail-before proof did not hold');
    expect(error.message).toContain('already passed before the change');
    expect(getTask(db, specId, 'TASK-001')?.status).toBe('in_progress');

    // The suite passed, so the run is recorded as passed; it is the proof that refused it.
    const runs = listTestRuns(db, specId, 'TASK-001');
    expect(runs).toHaveLength(1);
    expect(runs[0]?.passed).toBe(true);
    expect(runs[0]?.proof?.failed_before).toBe(false);
    // And a refused run does not reach the trace matrix, even though its suite passed.
    expect(testRefsForSpec(db, specId).size).toBe(0);
  });

  it('completes when the proof holds, and stores it on the run', () => {
    const specId = released();
    claimAt(specId, 'TASK-001', START);
    finish(specId, 'TASK-001', EVIDENCE, stubGate({ passed: true, proof: proof(true) }));
    expect(getTask(db, specId, 'TASK-001')?.status).toBe('completed');
    expect(listTestRuns(db, specId, 'TASK-001')[0]?.proof?.failed_before).toBe(true);
  });

  it('refuses a blocked scope report, naming the offending file', () => {
    const specId = released();
    claimAt(specId, 'TASK-001', START);
    const scope = {
      start_commit: START,
      mode: 'warn' as const,
      blocked: true,
      files: [
        {
          path: 'test/old.test.ts',
          change: 'deleted' as const,
          in_scope: false,
          reason: 'an existing test was removed; that is refused in every mode',
        },
      ],
    };

    const error = refused(() =>
      finish(specId, 'TASK-001', EVIDENCE, stubGate({ passed: true, scope })),
    );
    expect(error.message).toContain("out of the task's scope");
    expect(error.message).toContain('test/old.test.ts');
    expect(getTask(db, specId, 'TASK-001')?.status).toBe('in_progress');
  });

  it('records a warn-mode scope report without refusing', () => {
    const specId = released();
    claimAt(specId, 'TASK-001', START);
    const scope = {
      start_commit: START,
      mode: 'warn' as const,
      blocked: false,
      files: [
        {
          path: 'src/other.ts',
          change: 'modified' as const,
          in_scope: false,
          reason: 'existing file the task does not cite',
        },
      ],
    };
    finish(specId, 'TASK-001', EVIDENCE, stubGate({ passed: true, scope }));
    expect(getTask(db, specId, 'TASK-001')?.status).toBe('completed');
    expect(listTestRuns(db, specId, 'TASK-001')[0]?.scope?.files[0]?.in_scope).toBe(false);
  });

  it('counts files an earlier task changed in scope for the next task', () => {
    const specId = released();
    claimAt(specId, 'TASK-001', START);
    const scope = {
      start_commit: START,
      mode: 'warn' as const,
      blocked: false,
      files: [{ path: 'src/gst.ts', change: 'added' as const, in_scope: true, reason: 'new file' }],
    };
    finish(specId, 'TASK-001', EVIDENCE, stubGate({ passed: true, scope }));

    claimAt(specId, 'TASK-002', START);
    const gate = stubGate();
    finish(specId, 'TASK-002', EVIDENCE, gate);
    expect(gate.requests[0]?.earlierFiles).toEqual(['src/gst.ts']);
  });

  it('clears the start commit when a claim is released', async () => {
    const { releaseTask } = await import('../src/index.ts');
    const specId = released();
    claimAt(specId, 'TASK-001', START);
    releaseTask(db, {
      specId,
      taskKey: 'TASK-001',
      reason: 'claimed the wrong task',
      actor: AGENT,
      expectedVersion: current(specId).version,
    });
    claimAt(specId, 'TASK-001', null);
    const gate = stubGate();
    finish(specId, 'TASK-001', EVIDENCE, gate);
    expect(gate.requests[0]?.startCommit).toBeNull();
  });
});

describe('test run ordering', () => {
  it('returns runs recorded in the same millisecond in the order they happened', () => {
    const specId = released();
    claim(specId, 'TASK-001');
    for (let i = 0; i < 20; i += 1) {
      try {
        finish(
          specId,
          'TASK-001',
          EVIDENCE,
          stubGate({ passed: false, output: `run ${String(i)}` }),
        );
      } catch (error) {
        if (!(error instanceof Error)) throw error;
      }
    }
    const tails = listTestRuns(db, specId, 'TASK-001').map((r) => r.output_tail);
    expect(tails).toEqual(Array.from({ length: 20 }, (_, i) => `run ${String(i)}`));
  });
});

describe('secrets on completeTask', () => {
  it('refuses a run that found a credential, naming where, and keeps it off the trace', () => {
    const specId = released();
    claim(specId, 'TASK-001');
    let message = '';
    try {
      finish(
        specId,
        'TASK-001',
        EVIDENCE,
        stubGate({
          passed: true,
          secrets: [
            { path: 'src/config.ts', line: 3, kind: 'AWS access key id', preview: 'AKIA…' },
          ],
        }),
      );
    } catch (error) {
      message = error instanceof Error ? error.message : '';
    }
    expect(message).toContain('looks like a credential at src/config.ts:3 (AWS access key id)');
    expect(getTask(db, specId, 'TASK-001')?.status).toBe('in_progress');
    expect(listTestRuns(db, specId, 'TASK-001')[0]?.secrets?.[0]?.preview).toBe('AKIA…');
    expect(testRefsForSpec(db, specId).size).toBe(0);
  });
});
