/**
 * The implementation phase, driven through the real MCP server.
 *
 * Everything before this script is AgentForge's own work: four agents, three human
 * gates, three documents. Past the release gate the actor changes — the approved tasks
 * are handed to **Claude Code**, which claims and completes them over MCP while the
 * `PreToolUse` hook refuses file edits outside an approved state.
 *
 * That last leg had test coverage but had never been run as a separate process against
 * a real database, so it was the one part of the pipeline nobody had watched work. This
 * script does exactly what Claude Code does — spawns `packages/plugin/src/bin.ts` over
 * stdio, speaks MCP to it, and walks the task list to completion — with two deliberate
 * differences from the test suite:
 *
 * - it runs the server as a **subprocess launched from another directory**, which is how
 *   the plugin is really invoked and the only way to catch a path resolved against the
 *   wrong working directory;
 * - it runs against a **real database file**, not a fixture built in memory.
 *
 * It writes no code, so it cannot honestly complete a task: completion now goes through
 * the test gate, which needs a commit and a passing test run. What it proves instead is the
 * refusal. The server runs in a scratch git repository whose test command always fails;
 * the script claims the first task, asks to complete it, checks the gate refuses and
 * records the failed run, then releases the claim so the spec is left as it was found.
 *
 *   npm run sdd:smoke:implement -- <spec-id>
 *
 * $0, no API key: the implementation phase is orchestration, not inference.
 */
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { REPO_ROOT, resolveDbPath } from '@agentforge/db';

const specId = process.argv[2];

if (specId === undefined || specId.length === 0) {
  process.stderr.write(
    'usage: npm run sdd:smoke:implement -- <spec-id>\n' +
      '  the spec must be at READY_FOR_IMPLEMENTATION\n',
  );
  process.exit(1);
}

/**
 * The text payload of a tool result, parsed as the JSON the server promises.
 *
 * Typed structurally rather than as `CallToolResult`, because `callTool` returns a union
 * that still includes the SDK's legacy `toolResult` shape. Narrowing here keeps the call
 * sites clean and means a server that returned something unexpected fails with a
 * sentence rather than a cast.
 */
function payload(result: Record<string, unknown>): Record<string, unknown> {
  const parts = result['content'];
  if (!Array.isArray(parts)) throw new Error('tool result carried no content array');

  const text = (parts as readonly unknown[])
    .map((part) =>
      typeof part === 'object' && part !== null && 'text' in part && typeof part.text === 'string'
        ? part.text
        : '',
    )
    .join('\n')
    .trim();

  if (text.length === 0) throw new Error('tool returned no text content');

  const parsed: unknown = JSON.parse(text);
  if (typeof parsed !== 'object' || parsed === null) {
    throw new Error(`tool returned a non-object payload: ${text.slice(0, 120)}`);
  }

  return parsed as Record<string, unknown>;
}

function str(value: unknown): string {
  return typeof value === 'string' ? value : JSON.stringify(value);
}

const dbPath = resolveDbPath();

// Launched from somewhere else entirely, because Claude Code runs in the repository
// being implemented — not in this one. Any path the server resolves against its working
// directory rather than its own location fails here and nowhere else.
//
// A scratch git repository stands in for that repository: one committed placeholder test
// file and a test command that always fails, so the gate has something real to refuse.
const scratch = mkdtempSync(join(tmpdir(), 'agentforge-implement-smoke-'));
const scratchGit = (...args: string[]): string =>
  execFileSync(
    'git',
    [
      '-c',
      'user.name=AgentForge smoke',
      '-c',
      'user.email=smoke@example.com',
      '-c',
      'commit.gpgsign=false',
      ...args,
    ],
    { cwd: scratch, encoding: 'utf8' },
  ).trim();
scratchGit('init', '-q');
mkdirSync(join(scratch, 'smoke'));
writeFileSync(join(scratch, 'smoke', 'placeholder.test.js'), '// smoke placeholder\n');
scratchGit('add', '-A');
scratchGit('commit', '-q', '-m', 'smoke placeholder');
const head = scratchGit('rev-parse', 'HEAD');

const transport = new StdioClientTransport({
  command: process.execPath,
  args: [resolve(REPO_ROOT, 'packages/plugin/src/bin.ts')],
  env: {
    ...process.env,
    SDD_DB_PATH: dbPath,
    SDD_SPEC_ID: specId,
    SDD_TEST_COMMAND: 'node -e "console.error(\'smoke: failing on purpose\'); process.exit(1)"',
  },
  cwd: scratch,
});

const client = new Client({ name: 'agentforge-implement-smoke', version: '0.1.0' });
await client.connect(transport);

process.stdout.write(`database   ${dbPath}\n`);

const tools = await client.listTools();
process.stdout.write(`tools      ${tools.tools.map((tool) => tool.name).join(', ')}\n`);

const spec = payload(
  await client.callTool({ name: 'get_approved_spec', arguments: { spec_id: specId } }),
);

process.stdout.write(
  `spec       ${str(spec['title'])}\n` +
    `status     ${str(spec['status'])}\n` +
    `editing    ${spec['implementation_permitted'] === true ? 'permitted' : 'NOT permitted'}\n`,
);

if (spec['implementation_permitted'] !== true) {
  process.stderr.write(
    '\nThe spec has not been released for implementation, so the hook would deny every\n' +
      'edit. Approve the tasks first — that gate is what permits file edits.\n',
  );
  await client.close();
  process.exit(1);
}

let refused = 0;

// Bounded rather than `while (true)`: a server bug that kept offering the same task
// would otherwise spin forever against a real database.
for (let round = 0; round < 50; round += 1) {
  const offer = payload(
    await client.callTool({ name: 'next_task', arguments: { spec_id: specId } }),
  );
  const task = offer['task'];

  if (task === null || task === undefined) {
    process.stdout.write(
      `\nnothing left to claim — ${str(offer['reason'] ?? 'no task offered')}\n`,
    );
    break;
  }

  const row = task as Record<string, unknown>;
  const key = str(row['task_key']);

  process.stdout.write(`\n${key}  ${str(row['title'])}\n`);

  const criteria = payload(
    await client.callTool({
      name: 'get_acceptance_criteria',
      arguments: { spec_id: specId, task_key: key },
    }),
  );
  const list = Array.isArray(criteria['acceptance_criteria'])
    ? criteria['acceptance_criteria']
    : [];
  process.stdout.write(
    `  verifies   ${
      list.map((item) => str((item as Record<string, unknown>)['id'])).join(', ') || '(none)'
    }\n`,
  );

  const started = payload(
    await client.callTool({ name: 'start_task', arguments: { spec_id: specId, task_key: key } }),
  );
  process.stdout.write(`  claimed    spec is ${str(started['spec_status'])}\n`);

  const attempt = await client.callTool({
    name: 'complete_task',
    arguments: {
      task_key: key,
      evidence:
        `Smoke run: ${key} was claimed to check that the test gate refuses a completion ` +
        'whose tests fail. No source files were modified.',
      commit: head,
      tests: list.map((item) => ({
        criterion_id: str((item as Record<string, unknown>)['id']),
        test_ref: 'smoke/placeholder.test.js',
      })),
    },
  });
  const refusal = JSON.stringify(attempt.content);
  if (attempt.isError !== true || !refusal.includes('test gate refused')) {
    process.stderr.write(`  the gate did NOT refuse a failing run: ${refusal.slice(0, 400)}\n`);
    await client.close();
    process.exit(1);
  }
  process.stdout.write('  refused    the test gate refused the failing run, as it must\n');

  await client.callTool({
    name: 'release_task',
    arguments: { task_key: key, reason: 'Smoke run finished; releasing the claim it made.' },
  });
  process.stdout.write('  released   claim given back\n');
  refused += 1;
  break;
}

const final = payload(
  await client.callTool({ name: 'get_approved_spec', arguments: { spec_id: specId } }),
);

process.stdout.write(
  `\n${String(refused)} completion(s) refused by the test gate. Final state: ${str(final['status'])}\n`,
);

await client.close();
