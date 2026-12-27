import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { generateKeyPairSync, sign, type KeyObject } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { TasksProposalSchema } from '@agentforge/contract';

/**
 * The CI gate over HTTP: GitHub OIDC tokens checked for real (signature, issuer,
 * audience, expiry), against a local key standing in for GitHub's.
 */

const dir = mkdtempSync(join(tmpdir(), 'agentforge-ci-route-'));
process.env['SDD_DB_PATH'] = join(dir, 'ci.db');
process.env['BETTER_AUTH_SECRET'] ??= 'ci-route-test-secret-0123456789abcdefghijklmn';

const { getDb, closeDb } = await import('@agentforge/db');
const orch = await import('@agentforge/orchestrator');
const helpers = await import('../../../packages/orchestrator/test/helpers.ts');
const oidc = await import('@/lib/github-oidc');
const claimsRoute = await import('@/app/api/ci/claims/route');
const resultRoute = await import('@/app/api/ci/claims/[claimId]/result/route');
const linkRoute = await import('@/app/api/specs/[id]/github/route');
const { createTestSession } = await import('./session');
const owner = await createTestSession('owner@ci.dev', 'Owner');

const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const other = generateKeyPairSync('rsa', { modulusLength: 2048 });

beforeAll(() => {
  oidc.useOidcKeysForTests([{ ...(publicKey.export({ format: 'jwk' }) as object), kid: 'k1' }]);
});
afterAll(() => {
  oidc.useOidcKeysForTests(null);
  closeDb();
  rmSync(dir, { recursive: true, force: true });
});

function jwt(claims: Record<string, unknown>, key: KeyObject = privateKey, kid = 'k1'): string {
  const enc = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const now = Math.floor(Date.now() / 1000);
  const head = enc({ alg: 'RS256', typ: 'JWT', kid });
  const body = enc({
    iss: oidc.GITHUB_ISSUER,
    aud: 'agentforge',
    iat: now,
    nbf: now - 5,
    exp: now + 300,
    repository: 'acme/billing',
    run_id: '42',
    ...claims,
  });
  return `${head}.${body}.${sign('RSA-SHA256', Buffer.from(`${head}.${body}`), key).toString('base64url')}`;
}

const getClaims = async (token: string) =>
  await claimsRoute.GET(
    new Request('http://localhost/api/ci/claims', {
      headers: { authorization: `Bearer ${token}` },
    }),
  );

describe('GitHub OIDC tokens', () => {
  it('accepts a token GitHub signed for this audience', async () => {
    await expect(oidc.verifyGithubOidc(jwt({}), 'agentforge')).resolves.toMatchObject({
      repository: 'acme/billing',
    });
  });

  it.each([
    ['another key', () => jwt({}, other.privateKey)],
    ['an unknown key id', () => jwt({}, privateKey, 'k9')],
    ['another audience', () => jwt({ aud: 'someone-else' })],
    ['another issuer', () => jwt({ iss: 'https://evil.example' })],
    ['an expired token', () => jwt({ exp: Math.floor(Date.now() / 1000) - 3600 })],
    ['no repository', () => jwt({ repository: undefined })],
  ])('refuses %s', async (_label, make) => {
    await expect(oidc.verifyGithubOidc(make(), 'agentforge')).rejects.toMatchObject({
      code: 'UNAUTHENTICATED',
    });
  });

  it('refuses a request with no token or a forged one', async () => {
    expect((await claimsRoute.GET(new Request('http://localhost/api/ci/claims'))).status).toBe(401);
    const forged = jwt({}).split('.');
    forged[1] = Buffer.from(
      JSON.stringify({
        repository: 'acme/billing',
        aud: 'agentforge',
        iss: oidc.GITHUB_ISSUER,
        exp: 9e9,
      }),
    ).toString('base64url');
    expect((await getClaims(forged.join('.'))).status).toBe(401);
  });
});

describe('the CI gate over HTTP', () => {
  async function linkedSpecWithClaim(sha: string): Promise<string> {
    const db = getDb();
    const spec = helpers.makeSpec(db);
    helpers.driveTo(db, spec.id, 'READY_FOR_IMPLEMENTATION');
    orch.syncTasks(db, spec.id, TasksProposalSchema.parse(helpers.samplePayload('tasks')));
    const response = await linkRoute.POST(
      owner.req(`/api/specs/${spec.id}/github`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ github_repo: 'acme/billing' }),
      }),
      { params: Promise.resolve({ id: spec.id }) },
    );
    expect(response.status).toBe(200);
    orch.startTask(db, {
      specId: spec.id,
      taskKey: 'TASK-001',
      actor: helpers.AGENT,
      expectedVersion: orch.getSpec(db, spec.id)!.version,
    });
    orch.claimCiCompletion(db, {
      specId: spec.id,
      taskKey: 'TASK-001',
      evidence: 'Added the GST validator with a test for AC-001, run in CI.',
      commit: sha,
      tests: [{ criterionId: 'AC-001', testRef: 'test/gst.test.mjs' }],
      actor: helpers.AGENT,
    });
    return spec.id;
  }

  it('lists claims only to CI in the linked repository', async () => {
    await linkedSpecWithClaim('a'.repeat(40));
    const mine = (await (await getClaims(jwt({}))).json()) as { claims: unknown[] };
    expect(mine.claims).toHaveLength(1);
    const theirs = (await (await getClaims(jwt({ repository: 'mallory/billing' }))).json()) as {
      claims: unknown[];
    };
    expect(theirs.claims).toHaveLength(0);
  });

  it('completes the task from a verified CI result, and refuses one from another repository', async () => {
    const sha = 'c'.repeat(40);
    const specId = await linkedSpecWithClaim(sha);
    const listed = (await (await getClaims(jwt({}))).json()) as {
      claims: { id: string; spec_id: string }[];
    };
    const claim = listed.claims.find((c) => c.spec_id === specId);
    if (claim === undefined) throw new Error('claim not listed');

    const post = async (token: string) =>
      await resultRoute.POST(
        new Request(`http://localhost/api/ci/claims/${claim.id}/result`, {
          method: 'POST',
          headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
          body: JSON.stringify({
            commit: sha,
            command: 'node {files}',
            exit_code: 0,
            passed: true,
            output_tail: '',
            duration_ms: 12,
            scope: { start_commit: 'b'.repeat(40), files: [], blocked: false, mode: 'strict' },
            proof: {
              start_commit: 'b'.repeat(40),
              command: 'node test/gst.test.mjs',
              exit_code: 1,
              after_exit_code: 0,
              failed_before: true,
              reason: null,
              output_tail: '',
            },
            secrets: [],
          }),
        }),
        { params: Promise.resolve({ claimId: claim.id }) },
      );

    expect((await post(jwt({ repository: 'mallory/billing' }))).status).toBe(404);
    const ok = await post(jwt({}));
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({ status: 'passed', reason: null, spec_completed: true });
    expect(orch.getSpec(getDb(), specId)?.status).toBe('DONE');
    const run = getDb()
      .$client.prepare('SELECT command FROM task_test_runs WHERE spec_id = ?')
      .get(specId) as { command: string };
    expect(run.command).toContain('GitHub Actions, acme/billing run 42');
  });
});
