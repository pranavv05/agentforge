import { afterAll, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/**
 * The spec lock download: refused until every document is approved, signed when it is,
 * and the public key served on its own so the private key never leaves the server.
 */

const dir = mkdtempSync(join(tmpdir(), 'agentforge-lock-route-'));
process.env['SDD_DB_PATH'] = join(dir, 'lock.db');
process.env['SDD_LOCK_KEY_PATH'] = join(dir, 'lock.key');

const { getDb, closeDb } = await import('@agentforge/db');
const { verifySpecLock } = await import('@agentforge/orchestrator');
const helpers = await import('../../../packages/orchestrator/test/helpers.ts');
const route = await import('@/app/api/specs/[id]/lock/route');
const { canLock } = await import('@/components/workspace/thread-header');
const { req, anonReq } = await (await import('./session')).createTestSession(helpers.HUMAN.id);

afterAll(() => {
  closeDb();
  rmSync(dir, { recursive: true, force: true });
});

const get = (id: string, query = '', anon = false) =>
  route.GET((anon ? anonReq : req)(`/api/specs/${id}/lock${query}`), {
    params: Promise.resolve({ id }),
  });

describe('GET /api/specs/:id/lock', () => {
  it('refuses a signed-out caller', async () => {
    const spec = helpers.makeSpec(getDb());
    expect((await get(spec.id, '', true)).status).toBe(401);
  });

  it('refuses a spec whose tasks are not approved', async () => {
    const spec = helpers.makeSpec(getDb());
    helpers.driveTo(getDb(), spec.id, 'TASKS_GENERATED');
    const response = await get(spec.id);
    expect(response.status).toBe(400);
    expect(await response.text()).toContain('not approved at their current version');
  });

  it('serves a lock that verifies against the key it serves', async () => {
    const spec = helpers.makeSpec(getDb());
    helpers.driveTo(getDb(), spec.id, 'READY_FOR_IMPLEMENTATION');

    const lockResponse = await get(spec.id);
    expect(lockResponse.status).toBe(200);
    expect(lockResponse.headers.get('content-disposition')).toContain(`${spec.id}.lock.json`);
    const lock: unknown = await lockResponse.json();

    const keyResponse = await get(spec.id, '?part=key');
    const pem = await keyResponse.text();
    expect(pem).toContain('BEGIN PUBLIC KEY');
    expect(pem).not.toContain('PRIVATE');
    expect(verifySpecLock(lock, pem).ok).toBe(true);
  });

  it('offers the download only once the tasks are approved', () => {
    expect(canLock('TASKS_GENERATED')).toBe(false);
    expect(canLock('READY_FOR_IMPLEMENTATION')).toBe(true);
    expect(canLock('DONE')).toBe(true);
  });
});
