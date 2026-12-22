import { afterAll, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/**
 * What the page says after a document is sent back.
 *
 * A send-back moves the spec into drafting but starts nothing. The page used to read the
 * drafting state as a run in progress and showed "Drafting requirements" with a ticking
 * timer, and no button, for four minutes, for a run that never began. These pin the
 * signal that tells the two apart.
 */

const dir = mkdtempSync(join(tmpdir(), 'agentforge-sendback-'));
process.env['SDD_DB_PATH'] = join(dir, 'sendback.db');

const { getDb, closeDb } = await import('@agentforge/db');
const orchestrator = await import('@agentforge/orchestrator');
const helpers = await import('../../../packages/orchestrator/test/helpers.ts');
const { buildThread } = await import('@/lib/thread');
const { runActivity } = await import('@/lib/activity');

afterAll(() => {
  closeDb();
  rmSync(dir, { recursive: true, force: true });
});

const db = getDb();

function activityOf(specId: string) {
  const spec = orchestrator.getSpec(db, specId);
  if (spec === undefined) throw new Error('spec vanished');
  return runActivity(db, specId, spec.status, buildThread(db, specId));
}

function sendBack(specId: string, decision: 'reject' | 'request_changes'): void {
  const head = orchestrator.getHeadArtifact(db, specId, 'requirements');
  orchestrator.decideArtifact(db, {
    specId,
    kind: 'requirements',
    contentHash: head?.contentHash ?? '',
    decision,
    comment: 'Cover credit notes too.',
    actor: helpers.HUMAN,
    expectedVersion: orchestrator.getSpec(db, specId)?.version ?? 0,
  });
}

describe('runActivity after a send-back', () => {
  it.each(['request_changes', 'reject'] as const)(
    'says the redraft has not started after %s',
    (decision) => {
      const spec = helpers.makeSpec(db);
      helpers.driveTo(db, spec.id, 'REQ_AWAITING_APPROVAL');
      sendBack(spec.id, decision);

      expect(orchestrator.getSpec(db, spec.id)?.status).toBe('REQ_DRAFTING');
      expect(activityOf(spec.id).awaitingRedraft).toBe(true);
    },
  );

  it('is not set for drafting a person started', () => {
    const spec = helpers.makeSpec(db);
    helpers.driveTo(db, spec.id, 'REQ_DRAFTING');
    expect(activityOf(spec.id).awaitingRedraft).toBe(false);
  });

  it('clears once a model call finishes after the send-back', async () => {
    const spec = helpers.makeSpec(db);
    helpers.driveTo(db, spec.id, 'REQ_AWAITING_APPROVAL');
    sendBack(spec.id, 'request_changes');
    // Timestamps are ISO strings; wait past the send-back's millisecond.
    await new Promise((resolve) => setTimeout(resolve, 5));
    orchestrator.recordLlmCall(db, {
      specId: spec.id,
      stage: 'requirements',
      model: 'claude-haiku-5-5',
      usage: {
        inputTokens: 10,
        outputTokens: 10,
        cacheReadInputTokens: 0,
        cacheCreationInputTokens: 0,
      },
      latencyMs: 1,
      fromCassette: false,
      correlationId: 'run_sendback',
    });
    expect(activityOf(spec.id).awaitingRedraft).toBe(false);
  });

  it('is not set at an approval gate', () => {
    const spec = helpers.makeSpec(db);
    helpers.driveTo(db, spec.id, 'REQ_AWAITING_APPROVAL');
    expect(activityOf(spec.id).awaitingRedraft).toBe(false);
  });
});
