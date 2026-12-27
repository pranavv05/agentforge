import { afterAll, describe, expect, it } from 'vitest';
import { execFileSync, spawn } from 'node:child_process';
import { generateKeyPairSync, sign } from 'node:crypto';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { TasksProposalSchema } from '@agentforge/contract';

/**
 * The CI gate end to end: the real `scripts/ci-gate.ts`, run as a process in a real git
 * repository, talking HTTP to the real route handlers, which verify a signed OIDC token
 * and complete the task through the orchestrator. Only Next.js's router is replaced, by
 * a few lines that hand each request to the same handler.
 */

const dir = mkdtempSync(join(tmpdir(), 'agentforge-ci-e2e-'));
process.env['SDD_DB_PATH'] = join(dir, 'ci.db');
process.env['BETTER_AUTH_SECRET'] ??= 'ci-e2e-test-secret-0123456789abcdefghijklmnop';

const { getDb, closeDb } = await import('@agentforge/db');
const orch = await import('@agentforge/orchestrator');
const helpers = await import('../../../packages/orchestrator/test/helpers.ts');
const oidc = await import('@/lib/github-oidc');
const claimsRoute = await import('@/app/api/ci/claims/route');
const resultRoute = await import('@/app/api/ci/claims/[claimId]/result/route');

const ROOT = resolve(import.meta.dirname, '../../..');
const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
oidc.useOidcKeysForTests([{ ...(publicKey.export({ format: 'jwk' }) as object), kid: 'k1' }]);

function token(): string {
  const enc = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const now = Math.floor(Date.now() / 1000);
  const head = enc({ alg: 'RS256', kid: 'k1' });
  const body = enc({
    iss: oidc.GITHUB_ISSUER,
    aud: 'agentforge',
    exp: now + 300,
    repository: 'acme/billing',
    run_id: '7',
  });
  return `${head}.${body}.${sign('RSA-SHA256', Buffer.from(`${head}.${body}`), privateKey).toString('base64url')}`;
}

async function body(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  return Buffer.concat(chunks).toString('utf8');
}

let server: Server;
const port = await new Promise<number>((done) => {
  server = createServer((req, res) => {
    void (async () => {
      const url = `http://127.0.0.1${req.url ?? '/'}`;
      const init: RequestInit = {
        method: req.method ?? 'GET',
        headers: req.headers as Record<string, string>,
        ...(req.method === 'POST' ? { body: await body(req) } : {}),
      };
      const match = /^\/api\/ci\/claims\/([^/]+)\/result$/.exec(req.url ?? '');
      const response =
        req.url === '/api/ci/claims'
          ? await claimsRoute.GET(new Request(url, init))
          : match?.[1] !== undefined
            ? await resultRoute.POST(new Request(url, init), {
                params: Promise.resolve({ claimId: decodeURIComponent(match[1]) }),
              })
            : new Response('not found', { status: 404 });
      res.writeHead(response.status, { 'content-type': 'application/json' });
      res.end(await response.text());
    })();
  }).listen(0, '127.0.0.1', () => {
    const address = server.address();
    done(typeof address === 'object' && address !== null ? address.port : 0);
  });
});

afterAll(() => {
  server.close();
  oidc.useOidcKeysForTests(null);
  closeDb();
  rmSync(dir, { recursive: true, force: true });
});

const repo = join(dir, 'repo');
const git = (...args: string[]) =>
  execFileSync('git', args, {
    cwd: repo,
    encoding: 'utf8',
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 't',
      GIT_AUTHOR_EMAIL: 't@x',
      GIT_COMMITTER_NAME: 't',
      GIT_COMMITTER_EMAIL: 't@x',
    },
  }).trim();
const write = (path: string, text: string) => {
  mkdirSync(dirname(join(repo, path)), { recursive: true });
  writeFileSync(join(repo, path), text);
};

function runScript(): Promise<{ code: number | null; out: string }> {
  return new Promise((done) => {
    const child = spawn(
      'npx',
      [
        'tsx',
        join(ROOT, 'scripts/ci-gate.ts'),
        '--server',
        `http://127.0.0.1:${String(port)}`,
        '--repo',
        repo,
        '--base',
        'main',
        '--test-command',
        'node test/gst.test.mjs',
      ],
      { cwd: ROOT, env: { ...process.env, AGENTFORGE_CI_TOKEN: token(), GITHUB_STEP_SUMMARY: '' } },
    );
    let out = '';
    child.stdout.on('data', (d: Buffer) => (out += d.toString()));
    child.stderr.on('data', (d: Buffer) => (out += d.toString()));
    child.on('close', (code) => {
      done({ code, out });
    });
  });
}

describe('the CI gate, end to end', () => {
  it('verifies a claimed task on the runner and completes it on the server', async () => {
    mkdirSync(repo, { recursive: true });
    git('init', '-q', '-b', 'main');
    write('src/existing.mjs', 'export const old = 1;\n');
    git('add', '-A');
    git('commit', '-q', '-m', 'base');
    git('checkout', '-q', '-b', 'feature');
    write('src/gst.mjs', 'export const valid = (inv) => Boolean(inv.gstin);\n');
    write(
      'test/gst.test.mjs',
      "import { valid } from '../src/gst.mjs';\nprocess.exit(valid({ gstin: 'x' }) && !valid({}) ? 0 : 1);\n",
    );
    git('add', '-A');
    git('commit', '-q', '-m', 'Add GST validator');
    const head = git('rev-parse', 'HEAD');

    const db = getDb();
    const spec = helpers.makeSpec(db);
    helpers.driveTo(db, spec.id, 'READY_FOR_IMPLEMENTATION');
    orch.syncTasks(db, spec.id, TasksProposalSchema.parse(helpers.samplePayload('tasks')));
    orch.linkGithubRepo(db, {
      specId: spec.id,
      repo: 'acme/billing',
      actor: helpers.HUMAN,
      correlationId: 'run_e2e',
    });
    orch.startTask(db, {
      specId: spec.id,
      taskKey: 'TASK-001',
      actor: helpers.AGENT,
      expectedVersion: orch.getSpec(db, spec.id)!.version,
    });
    orch.claimCiCompletion(db, {
      specId: spec.id,
      taskKey: 'TASK-001',
      evidence: 'Added the GST validator in src/gst.mjs; its test covers AC-001.',
      commit: head.slice(0, 12),
      tests: [{ criterionId: 'AC-001', testRef: 'test/gst.test.mjs > rejects a missing GSTIN' }],
      actor: helpers.AGENT,
    });

    const { code, out } = await runScript();
    expect(out).toContain('TASK-001');
    expect(out).toContain('passed; the spec is done');
    expect(code).toBe(0);
    expect(orch.getSpec(db, spec.id)?.status).toBe('DONE');
  }, 120_000);

  it('says so when nothing is waiting', async () => {
    const { code, out } = await runScript();
    expect(code).toBe(0);
    expect(out).toContain('No task completions are waiting for acme/billing');
  }, 120_000);
});
