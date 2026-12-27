import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AgentForgeError } from '@agentforge/contract';
import type { Actor } from '../src/types.ts';
import {
  approvalProgress,
  buildSpecLock,
  createSpec,
  decideArtifact,
  getHeadArtifact,
  getSpec,
  listAuditEntries,
  transition,
  verifySpecLock,
} from '../src/index.ts';
import { loadOrCreateSigner } from '../src/spec-lock-sign.ts';
import { HUMAN, ORCHESTRATOR, makeTestDb, putArtifact, type TestDb } from './helpers.ts';
import { join } from 'node:path';

/**
 * Two-person approval.
 *
 * A spec created with `requiredApprovals: 2` moves past a gate only once two different
 * people have approved the same version. The count lives in the transition guard, so it
 * holds for every caller of transition(), not only for decideArtifact.
 */

const SECOND: Actor = { id: 'second@example.com', type: 'human' };
const THIRD: Actor = { id: 'third@example.com', type: 'human' };

let t: TestDb;
beforeEach(() => {
  t = makeTestDb();
});
afterEach(() => {
  t.cleanup();
});

function spec2(required = 2) {
  return createSpec(t.db, {
    title: 'Two-person spec',
    description: 'Needs two approvers.',
    mode: 'greenfield',
    repo_path: null,
    actor: HUMAN,
    requiredApprovals: required,
  });
}

const now = (id: string) => {
  const s = getSpec(t.db, id);
  if (s === undefined) throw new Error('spec vanished');
  return s;
};

const step = (id: string, to: Parameters<typeof transition>[1]['to']) => {
  const s = now(id);
  transition(t.db, {
    specId: id,
    from: s.status,
    to,
    actor: ORCHESTRATOR,
    expectedVersion: s.version,
  });
};

const approve = (id: string, kind: 'requirements' | 'design' | 'tasks', actor: Actor) => {
  const head = getHeadArtifact(t.db, id, kind);
  if (head === undefined) throw new Error(`no ${kind}`);
  return decideArtifact(t.db, {
    specId: id,
    kind,
    contentHash: head.contentHash,
    decision: 'approve',
    actor,
    expectedVersion: now(id).version,
  });
};

function awaitingRequirements(required = 2) {
  const spec = spec2(required);
  step(spec.id, 'REQ_DRAFTING');
  putArtifact(t.db, spec.id, 'requirements');
  step(spec.id, 'REQ_AWAITING_APPROVAL');
  return spec.id;
}

function code(fn: () => unknown): string {
  try {
    fn();
  } catch (error) {
    return (error as AgentForgeError).code;
  }
  return 'NO_ERROR';
}

describe('two-person approval', () => {
  it('records the first approval as progress and leaves the spec at the gate', () => {
    const id = awaitingRequirements();
    const before = now(id);

    const first = approve(id, 'requirements', HUMAN);
    expect(first.approvalsNeeded).toBe(1);
    expect(now(id).status).toBe('REQ_AWAITING_APPROVAL');
    // The version does not move, so the next reviewer's expected_version still holds.
    expect(now(id).version).toBe(before.version);

    const audit = listAuditEntries(t.db, id);
    expect(audit.at(-1)?.reason).toMatch(/requirements approval 1 of 2/);
    expect(approvalProgress(t.db, id, 'requirements')).toMatchObject({
      required: 2,
      approvers: [HUMAN.id],
    });
  });

  it('refuses the same person approving twice', () => {
    const id = awaitingRequirements();
    approve(id, 'requirements', HUMAN);
    expect(code(() => approve(id, 'requirements', HUMAN))).toBe('PRECONDITION_FAILED');
    expect(now(id).status).toBe('REQ_AWAITING_APPROVAL');
  });

  it('moves on when a second, different person approves', () => {
    const id = awaitingRequirements();
    approve(id, 'requirements', HUMAN);
    const second = approve(id, 'requirements', SECOND);
    expect(second.approvalsNeeded).toBe(0);
    expect(now(id).status).toBe('REQ_APPROVED');
  });

  it('will not let a direct transition skip the second approver', () => {
    const id = awaitingRequirements();
    approve(id, 'requirements', HUMAN);
    const s = now(id);
    expect(
      code(() =>
        transition(t.db, {
          specId: id,
          from: s.status,
          to: 'REQ_APPROVED',
          actor: HUMAN,
          expectedVersion: s.version,
        }),
      ),
    ).toBe('PRECONDITION_FAILED');
  });

  it('starts the count again when the document is redrafted', () => {
    const id = awaitingRequirements();
    approve(id, 'requirements', HUMAN);
    // A send-back by anyone returns the spec to drafting.
    const head = getHeadArtifact(t.db, id, 'requirements');
    decideArtifact(t.db, {
      specId: id,
      kind: 'requirements',
      contentHash: head?.contentHash ?? '',
      decision: 'request_changes',
      comment: 'tighten AC-001',
      actor: SECOND,
      expectedVersion: now(id).version,
    });
    putArtifact(t.db, id, 'requirements');
    step(id, 'REQ_AWAITING_APPROVAL');

    // The first approval was of the old version, so it does not count toward the new one.
    expect(approvalProgress(t.db, id, 'requirements').approvers).toEqual([]);
    expect(approve(id, 'requirements', HUMAN).approvalsNeeded).toBe(1);
  });

  it('leaves a one-approver spec exactly as before', () => {
    const id = awaitingRequirements(1);
    expect(approve(id, 'requirements', HUMAN).approvalsNeeded).toBe(0);
    expect(now(id).status).toBe('REQ_APPROVED');
  });

  it('refuses a required count outside 1 to 5', () => {
    expect(code(() => spec2(0))).toBe('VALIDATION_FAILED');
    expect(code(() => spec2(6))).toBe('VALIDATION_FAILED');
  });
});

describe('the spec lock with two approvers', () => {
  function released(required: number) {
    const id = awaitingRequirements(required);
    const people = [HUMAN, SECOND, THIRD].slice(0, required);
    for (const p of people) approve(id, 'requirements', p);
    step(id, 'DESIGN_DRAFTING');
    putArtifact(t.db, id, 'design');
    step(id, 'DESIGN_AWAITING_APPROVAL');
    for (const p of people) approve(id, 'design', p);
    putArtifact(t.db, id, 'tasks');
    step(id, 'TASKS_GENERATED');
    for (const p of people) approve(id, 'tasks', p);
    expect(now(id).status).toBe('READY_FOR_IMPLEMENTATION');
    return id;
  }

  const signer = () => loadOrCreateSigner(join(t.path, '..', 'key.pem'));

  it('lists every approver and the rule, inside the signature', () => {
    const id = released(2);
    const key = signer();
    const lock = buildSpecLock(t.db, id, { signer: key, actor: HUMAN.id });
    expect(lock.required_approvals).toBe(2);
    expect(lock.approvals).toHaveLength(6);
    expect(lock.approvals.filter((a) => a.kind === 'design').map((a) => a.actor)).toEqual([
      HUMAN.id,
      SECOND.id,
    ]);
    expect(verifySpecLock(lock, key.publicKeyPem).ok).toBe(true);

    // Dropping an approver breaks the signature, so a lock cannot be thinned after export.
    const thinned = { ...lock, approvals: lock.approvals.slice(0, 5) };
    expect(verifySpecLock(thinned, key.publicKeyPem).ok).toBe(false);
  });

  it('writes a one-approver lock with no new field', () => {
    const id = released(1);
    const lock = buildSpecLock(t.db, id, { signer: signer(), actor: HUMAN.id });
    expect('required_approvals' in lock).toBe(false);
    expect(lock.approvals).toHaveLength(3);
  });
});
