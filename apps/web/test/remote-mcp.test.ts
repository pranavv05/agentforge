import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { TasksProposalSchema } from '@agentforge/contract';

/**
 * The remote MCP endpoint, driven by the real MCP client over the real Streamable HTTP
 * transport. The client's fetch is pointed at the route handler itself, so every byte goes
 * through the same code a network request would; only the socket is skipped.
 */

const dir = mkdtempSync(join(tmpdir(), 'agentforge-remote-mcp-'));
process.env['SDD_DB_PATH'] = join(dir, 'remote.db');

const { getDb, closeDb } = await import('@agentforge/db');
const orchestrator = await import('@agentforge/orchestrator');
const helpers = await import('../../../packages/orchestrator/test/helpers.ts');
const route = await import('@/app/api/mcp/route');
const { allowedRepos, checkRemoteAccess, MIN_TOKEN_LENGTH } = await import('@/lib/remote-mcp');

const TOKEN = 't'.repeat(MIN_TOKEN_LENGTH);
const db = getDb();

afterAll(() => {
  closeDb();
  rmSync(dir, { recursive: true, force: true });
});

beforeEach(() => {
  process.env['SDD_MCP_TOKEN'] = TOKEN;
  delete process.env['SDD_MCP_REPOS'];
});

const tasks = TasksProposalSchema.parse({
  implementation_order_rationale: 'One task.',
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
  ],
});

function released(): string {
  const spec = helpers.makeSpec(db);
  helpers.driveTo(db, spec.id, 'READY_FOR_IMPLEMENTATION');
  orchestrator.syncTasks(db, spec.id, tasks);
  return spec.id;
}

async function connect(headers: Record<string, string>): Promise<Client> {
  const transport = new StreamableHTTPClientTransport(new URL('http://agentforge.test/api/mcp'), {
    requestInit: { headers },
    fetch: (input, init) => route.POST(new Request(input, init)),
  });
  const client = new Client({ name: 'remote-test', version: '1.0.0' });
  await client.connect(transport);
  return client;
}

function text(result: unknown): { error: boolean; body: string } {
  const r = result as { isError?: boolean; content: { text: string }[] };
  return { error: r.isError === true, body: r.content[0]?.text ?? '' };
}

describe('/api/mcp', () => {
  it('is off without a token, and says how to turn it on', async () => {
    delete process.env['SDD_MCP_TOKEN'];
    const response = await route.POST(
      new Request('http://x/api/mcp', { method: 'POST', body: '{}' }),
    );
    expect(response.status).toBe(503);
    expect(await response.text()).toContain('SDD_MCP_TOKEN');
  });

  it('refuses a wrong token and a missing spec', async () => {
    const wrong = await route.POST(
      new Request('http://x/api/mcp', {
        method: 'POST',
        headers: { authorization: `Bearer ${'x'.repeat(MIN_TOKEN_LENGTH)}` },
      }),
    );
    expect(wrong.status).toBe(401);
    expect(wrong.headers.get('www-authenticate')).toBe('Bearer');

    const noSpec = await route.POST(
      new Request('http://x/api/mcp', {
        method: 'POST',
        headers: { authorization: `Bearer ${TOKEN}` },
      }),
    );
    expect(noSpec.status).toBe(400);

    const unknown = await route.POST(
      new Request('http://x/api/mcp', {
        method: 'POST',
        headers: { authorization: `Bearer ${TOKEN}`, 'x-sdd-spec': 'spec_doesnotexist' },
      }),
    );
    expect(unknown.status).toBe(404);
  });

  it('serves the tools to a real MCP client, and none of them can approve', async () => {
    const specId = released();
    const client = await connect({ authorization: `Bearer ${TOKEN}`, 'x-sdd-spec': specId });

    const names = (await client.listTools()).tools.map((t) => t.name).sort();
    expect(names).toContain('get_approved_spec');
    expect(names).toContain('complete_task');
    expect(names.some((n) => /^(approve|decide|reject)|_(approve|decide)$/.test(n))).toBe(false);

    const spec = text(await client.callTool({ name: 'get_approved_spec', arguments: {} }));
    expect(spec.error).toBe(false);
    expect(spec.body).toContain(specId);

    const claimed = text(
      await client.callTool({ name: 'start_task', arguments: { task_key: 'TASK-001' } }),
    );
    expect(claimed.error).toBe(false);
    await client.close();
  });

  it('refuses complete_task when no allow-listed repository is bound', async () => {
    const specId = released();
    const client = await connect({
      authorization: `Bearer ${TOKEN}`,
      'x-sdd-spec': specId,
      // Named, but not on the allow-list: ignored.
      'x-sdd-repo': dir,
    });
    await client.callTool({ name: 'start_task', arguments: { task_key: 'TASK-001' } });
    const done = text(
      await client.callTool({
        name: 'complete_task',
        arguments: {
          task_key: 'TASK-001',
          evidence: 'Added the validator with a test for each field.',
          commit: 'a'.repeat(40),
          tests: [{ criterion_id: 'AC-001', test_ref: 'test/v.test.ts' }],
        },
      }),
    );
    expect(done.error).toBe(true);
    expect(done.body).toContain('no repository bound');
    expect(orchestrator.getTask(db, specId, 'TASK-001')?.status).toBe('in_progress');
    await client.close();
  });
});

describe('remote access rules', () => {
  const headers = (h: Record<string, string>) => new Headers(h);

  it('treats a short token as no token', () => {
    const r = checkRemoteAccess(headers({}), { SDD_MCP_TOKEN: 'short' });
    expect(r).toMatchObject({ ok: false, status: 503 });
  });

  it('binds a repository only when it is on the allow-list', () => {
    const env = { SDD_MCP_TOKEN: TOKEN, SDD_MCP_REPOS: '/srv/app, relative/path ,/srv/other' };
    const base = { authorization: `Bearer ${TOKEN}`, 'x-sdd-spec': 'spec_abcdefgh12' };
    expect(checkRemoteAccess(headers({ ...base, 'x-sdd-repo': '/srv/app' }), env)).toEqual({
      ok: true,
      specId: 'spec_abcdefgh12',
      repo: '/srv/app',
    });
    expect(
      checkRemoteAccess(headers({ ...base, 'x-sdd-repo': '/srv/app/../evil' }), env),
    ).toMatchObject({
      ok: true,
      repo: null,
    });
    expect(
      checkRemoteAccess(headers({ ...base, 'x-sdd-repo': 'relative/path' }), env),
    ).toMatchObject({
      repo: null,
    });
    expect(allowedRepos(env.SDD_MCP_REPOS)).toEqual(['/srv/app', '/srv/other']);
    expect(allowedRepos(undefined)).toEqual([]);
  });

  it('accepts the bearer scheme case-insensitively, and nothing else', () => {
    const env = { SDD_MCP_TOKEN: TOKEN };
    expect(
      checkRemoteAccess(
        headers({ authorization: `bearer ${TOKEN}`, 'x-sdd-spec': 'spec_abcdefgh12' }),
        env,
      ).ok,
    ).toBe(true);
    expect(
      checkRemoteAccess(
        headers({ authorization: `Basic ${TOKEN}`, 'x-sdd-spec': 'spec_abcdefgh12' }),
        env,
      ),
    ).toMatchObject({ ok: false, status: 401 });
  });
});
