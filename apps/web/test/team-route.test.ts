import { afterAll, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/**
 * Roles over HTTP: what each role may do, the owner's team controls, and two-person
 * approval through the real decide route.
 */

const dir = mkdtempSync(join(tmpdir(), 'agentforge-team-'));
process.env['SDD_DB_PATH'] = join(dir, 'team.db');
process.env['BETTER_AUTH_SECRET'] ??= 'team-test-secret-0123456789abcdefghijklmnop';

const { getDb, closeDb } = await import('@agentforge/db');
const { getHeadArtifact, getSpec, transition } = await import('@agentforge/orchestrator');
const helpers = await import('../../../packages/orchestrator/test/helpers.ts');
const teamRoute = await import('@/app/api/team/route');
const roleRoute = await import('@/app/api/team/[userId]/role/route');
const removeRoute = await import('@/app/api/team/[userId]/remove/route');
const specsRoute = await import('@/app/api/specs/route');
const decideRoute = await import('@/app/api/specs/[id]/artifacts/[kind]/decide/route');
const { createTestSession } = await import('./session');

// First account: owner. Then an invited reviewer, then a walk-in viewer.
const owner = await createTestSession('owner@team.dev', 'Owner');
process.env['SDD_ALLOWED_EMAILS'] = 'rev@team.dev';
const reviewer = await createTestSession('rev@team.dev', 'Rev');
process.env['SDD_SIGNUP'] = 'open';
const viewer = await createTestSession('walkin@team.dev', 'Walk In');
delete process.env['SDD_SIGNUP'];
delete process.env['SDD_ALLOWED_EMAILS'];

afterAll(() => {
  delete process.env['SDD_REQUIRED_APPROVALS'];
  closeDb();
  rmSync(dir, { recursive: true, force: true });
});

type Session = typeof owner;

const idOf = (email: string): string =>
  (getDb().$client.prepare('SELECT id FROM user WHERE email = ?').get(email) as { id: string }).id;

const team = async (s: Session) => await teamRoute.GET(s.req('/api/team'));
const setRole = async (s: Session, email: string, role: string) => {
  const userId = idOf(email);
  return await roleRoute.POST(
    s.req(`/api/team/${userId}/role`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ role }),
    }),
    { params: Promise.resolve({ userId }) },
  );
};
const createSpec = async (s: Session) =>
  await specsRoute.POST(
    s.req('/api/specs', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        title: 'Role check',
        description: 'A spec created over HTTP.',
        mode: 'greenfield',
        repo_path: null,
      }),
    }),
  );
const decide = async (s: Session, specId: string) => {
  const db = getDb();
  const head = getHeadArtifact(db, specId, 'requirements');
  const spec = getSpec(db, specId);
  return await decideRoute.POST(
    s.req(`/api/specs/${specId}/artifacts/requirements/decide`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        content_hash: head?.contentHash,
        decision: 'approve',
        comment: null,
        expected_version: spec?.version,
      }),
    }),
    { params: Promise.resolve({ id: specId, kind: 'requirements' }) },
  );
};

function awaitingRequirements(specId: string): void {
  const db = getDb();
  const step = (to: 'REQ_DRAFTING' | 'REQ_AWAITING_APPROVAL') => {
    const s = getSpec(db, specId);
    if (s === undefined) throw new Error('spec vanished');
    transition(db, {
      specId,
      from: s.status,
      to,
      actor: helpers.ORCHESTRATOR,
      expectedVersion: s.version,
    });
  };
  step('REQ_DRAFTING');
  helpers.putArtifact(db, specId, 'requirements');
  step('REQ_AWAITING_APPROVAL');
}

describe('roles over HTTP', () => {
  it('lists the team for anyone signed in, with the roles sign-up gave', async () => {
    const response = await team(viewer);
    expect(response.status).toBe(200);
    const body = (await response.json()) as { members: { email: string; role: string }[] };
    expect(body.members.map((m) => [m.email, m.role])).toEqual([
      ['owner@team.dev', 'owner'],
      ['rev@team.dev', 'reviewer'],
      ['walkin@team.dev', 'viewer'],
    ]);
  });

  it('refuses a viewer any write, with 403 and a reason that says who can help', async () => {
    const response = await createSpec(viewer);
    expect(response.status).toBe(403);
    const body = (await response.json()) as { error: { code: string; message: string } };
    expect(body.error.code).toBe('FORBIDDEN');
    expect(body.error.message).toMatch(/viewer.*Ask an owner/);
  });

  it('refuses a viewer an approval before reading anything', async () => {
    const spec = (await (await createSpec(reviewer)).json()) as { spec: { id: string } };
    awaitingRequirements(spec.spec.id);
    expect((await decide(viewer, spec.spec.id)).status).toBe(403);
  });

  it('keeps team changes for owners', async () => {
    expect((await setRole(reviewer, 'walkin@team.dev', 'owner')).status).toBe(403);
  });

  it('applies a promotion on the very next request', async () => {
    expect((await setRole(owner, 'walkin@team.dev', 'reviewer')).status).toBe(200);
    expect((await createSpec(viewer)).status).toBe(201);
    expect((await setRole(owner, 'walkin@team.dev', 'viewer')).status).toBe(200);
    expect((await createSpec(viewer)).status).toBe(403);
  });

  it('never leaves the server without an owner', async () => {
    const response = await setRole(owner, 'owner@team.dev', 'reviewer');
    expect(response.status).toBe(403);
    expect(await response.text()).toMatch(/only owner/);
  });

  it('refuses a role that does not exist', async () => {
    expect((await setRole(owner, 'rev@team.dev', 'admin')).status).toBe(400);
  });
});

describe('two-person approval over HTTP', () => {
  it('needs two different people, and says how many are left', async () => {
    process.env['SDD_REQUIRED_APPROVALS'] = '2';
    const created = (await (await createSpec(owner)).json()) as {
      spec: { id: string; required_approvals: number };
    };
    expect(created.spec.required_approvals).toBe(2);
    awaitingRequirements(created.spec.id);

    const first = (await (await decide(owner, created.spec.id)).json()) as {
      approvals_needed: number;
      spec: { status: string };
    };
    expect(first).toMatchObject({ approvals_needed: 1, spec: { status: 'REQ_AWAITING_APPROVAL' } });

    expect((await decide(owner, created.spec.id)).status).toBe(409);

    const second = (await (await decide(reviewer, created.spec.id)).json()) as {
      approvals_needed: number;
      spec: { status: string };
    };
    expect(second).toMatchObject({ approvals_needed: 0, spec: { status: 'REQ_APPROVED' } });
  });
});

describe('removing someone', () => {
  it('refuses removing yourself', async () => {
    const userId = idOf('owner@team.dev');
    const response = await removeRoute.POST(
      owner.req(`/api/team/${userId}/remove`, { method: 'POST' }),
      { params: Promise.resolve({ userId }) },
    );
    expect(response.status).toBe(403);
  });

  it('signs the person out everywhere and keeps their past decisions', async () => {
    const userId = idOf('rev@team.dev');
    const response = await removeRoute.POST(
      owner.req(`/api/team/${userId}/remove`, { method: 'POST' }),
      { params: Promise.resolve({ userId }) },
    );
    expect(response.status).toBe(200);
    expect((await team(reviewer)).status).toBe(401);
    const kept = getDb()
      .$client.prepare("SELECT count(*) AS n FROM approvals WHERE actor = 'rev@team.dev'")
      .get() as { n: number };
    expect(kept.n).toBeGreaterThan(0);
  });
});
