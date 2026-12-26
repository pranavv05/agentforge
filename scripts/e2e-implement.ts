/**
 * End to end, as a real user and a real agent would go: no API key, no stubs.
 *
 *   npm run e2e:implement
 *
 * 1. Builds a throwaway Node repository with `npm test`.
 * 2. Runs the real `npm run connect` CLI against it, pinned to a spec released for
 *    implementation (it creates one in a scratch database, the same way the seed does).
 * 3. Starts the MCP server exactly as Claude Code would from the repository's `.mcp.json`
 *    (same command, same arguments, the repository as cwd, no SDD_* in the environment),
 *    and runs the edit hook exactly as `.claude/settings.local.json` declares it.
 * 4. Plays the agent: an edit before claiming (refused), a claim, a test that tests
 *    nothing (refused by the fail-before proof), a real test (accepted), a pasted key
 *    (refused by the secrets scan), a deleted test (refused by scope), then DONE.
 *
 * Every step asserts; the script exits non-zero on the first surprise.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { createDb } from '../packages/db/src/index.ts';
import { getSpecGate } from '../packages/orchestrator/src/index.ts';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const scratch = mkdtempSync(join(tmpdir(), 'agentforge-e2e-'));
const repo = join(scratch, 'invoice-service');
const dbPath = join(scratch, 'agentforge.db');
let step = 0;

function ok(condition: boolean, what: string, detail?: unknown): void {
  step += 1;
  if (!condition) {
    console.error(`✗ ${String(step)}. ${what}`);
    if (detail !== undefined) console.error(detail);
    throw new Error(`e2e failed at step ${String(step)}: ${what}`);
  }
  console.log(`✓ ${String(step)}. ${what}`);
}

function git(...args: string[]): string {
  return execFileSync(
    'git',
    [
      '-c',
      'user.name=E2E',
      '-c',
      'user.email=e2e@example.com',
      '-c',
      'commit.gpgsign=false',
      ...args,
    ],
    { cwd: repo, encoding: 'utf8' },
  ).trim();
}

function write(path: string, contents: string): void {
  mkdirSync(dirname(join(repo, path)), { recursive: true });
  writeFileSync(join(repo, path), contents);
}

function commit(message: string): string {
  git('add', '-A');
  git('commit', '-q', '-m', message);
  return git('rev-parse', 'HEAD');
}

/**
 * A spec released for implementation: the real seed, into a scratch database. Its
 * "Invoice numbering series" fixture has two tasks; TASK-001 verifies AC-001 and AC-002,
 * TASK-002 verifies AC-001 and depends on TASK-001.
 */
function releasedSpec(): string {
  const seed = spawnSync('npx', ['tsx', join(ROOT, 'scripts', 'seed.ts')], {
    cwd: ROOT,
    encoding: 'utf8',
    env: { ...process.env, SDD_DB_PATH: dbPath, LOG_LEVEL: 'silent' },
  });
  if (seed.status !== 0) throw new Error(`seed failed: ${seed.stderr}`);
  const db = createDb(dbPath);
  const row = db.$client
    .prepare<[], { id: string }>("SELECT id FROM specs WHERE status = 'READY_FOR_IMPLEMENTATION'")
    .get();
  db.$client.close();
  if (row === undefined) throw new Error('the seed has no spec released for implementation');
  return row.id;
}

/** Runs the hook exactly as the settings file declares it. */
function hook(tool: string, input: Record<string, unknown>): { code: number | null; out: string } {
  const settings = JSON.parse(
    readFileSync(join(repo, '.claude', 'settings.local.json'), 'utf8'),
  ) as {
    hooks: { PreToolUse: { hooks: { command: string }[] }[] };
  };
  const command = settings.hooks.PreToolUse.at(-1)?.hooks[0]?.command ?? '';
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([k]) => !k.startsWith('SDD_')),
  );
  const r = spawnSync(command, {
    cwd: repo,
    shell: true,
    input: JSON.stringify({ tool_name: tool, cwd: repo, tool_input: input }),
    encoding: 'utf8',
    env,
  });
  return { code: r.status, out: `${r.stdout}${r.stderr}` };
}

async function main(): Promise<void> {
  // ---- the user's repository
  mkdirSync(repo, { recursive: true });
  git('init', '-q');
  write(
    'package.json',
    JSON.stringify(
      { name: 'invoice-service', private: true, scripts: { test: 'node --test' } },
      null,
      2,
    ),
  );
  write('src/series.js', 'module.exports = {};\n');
  write(
    'test/smoke.test.js',
    "require('node:test')('loads', () => { require('../src/series.js'); });\n",
  );
  const initial = commit('initial');

  const specId = releasedSpec();

  // ---- one-time setup, through the real CLI
  const connect = spawnSync(
    'npx',
    ['tsx', join(ROOT, 'scripts', 'connect.ts'), repo, '--spec', specId],
    {
      cwd: ROOT,
      encoding: 'utf8',
      env: { ...process.env, SDD_DB_PATH: dbPath },
    },
  );
  ok(connect.status === 0, 'npm run connect sets the repository up', connect.stderr);
  ok(
    git('status', '--porcelain') === '',
    'and leaves the working tree clean (nothing to commit)',
    git('status', '--porcelain'),
  );

  // ---- start the server as Claude Code would: from .mcp.json, nothing exported
  const mcp = JSON.parse(readFileSync(join(repo, '.mcp.json'), 'utf8')) as {
    mcpServers: Record<string, { command: string; args: string[] }>;
  };
  const entry = mcp.mcpServers['agentforge-sdd'];
  ok(entry !== undefined, '.mcp.json declares the agentforge-sdd server');
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (v !== undefined && !k.startsWith('SDD_')) env[k] = v;
  }
  const transport = new StdioClientTransport({
    command: entry?.command ?? 'node',
    args: entry?.args ?? [],
    cwd: repo,
    env,
    stderr: 'pipe',
  });
  const client = new Client({ name: 'e2e', version: '1.0.0' });
  await client.connect(transport);

  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const r = (await client.callTool({ name, arguments: args })) as {
      isError?: boolean;
      content: { text: string }[];
    };
    const text = r.content[0]?.text ?? '';
    return { error: r.isError === true, text };
  };

  const spec = await call('get_approved_spec');
  ok(
    !spec.error && spec.text.includes(specId),
    'the server found the database and the pinned spec with no exports',
    spec.text,
  );

  // ---- the edit hook, before any claim
  const early = hook('Write', { file_path: join(repo, 'src/series.js') });
  ok(
    early.code === 2 && early.out.includes('no task is in progress'),
    'an edit before claiming a task is refused by the hook, for that reason',
    early.out,
  );
  const read = hook('Bash', { command: 'ls src' });
  ok(read.code === 0, 'read-only Bash is still allowed', read.out);

  const next = await call('next_task');
  ok(next.text.includes('TASK-001'), 'next_task hands out TASK-001 first', next.text);
  const claimed = await call('start_task', { task_key: 'TASK-001' });
  ok(!claimed.error, 'start_task claims it', claimed.text);
  ok(
    hook('Write', { file_path: join(repo, 'src/series.js') }).code === 0,
    'the same edit is allowed once a task is claimed',
  );

  // ---- a lazy test: passes before the change too
  write('src/series.js', 'let n = 0;\nmodule.exports = { next: () => ++n };\n');
  write('test/series.test.js', "require('node:test')('series', () => {});\n");
  let head = commit('series counter, with a test that tests nothing');
  const lazy = await call('complete_task', {
    task_key: 'TASK-001',
    evidence: 'Added next() in src/series.js and test/series.test.js.',
    commit: head,
    tests: [
      { criterion_id: 'AC-001', test_ref: 'test/series.test.js > series' },
      { criterion_id: 'AC-002', test_ref: 'test/series.test.js > series' },
    ],
  });
  ok(
    lazy.error && lazy.text.includes('fail-before proof did not hold'),
    'a test that passes before the change is refused',
    lazy.text,
  );

  // ---- a real test
  write(
    'test/series.test.js',
    "const test = require('node:test'); const assert = require('node:assert');\n" +
      "test('series', () => { const s = require('../src/series.js'); assert.equal(s.next(), 1); assert.equal(s.next(), 2); });\n",
  );
  head = commit('a test that checks the counter');
  const real = await call('complete_task', {
    task_key: 'TASK-001',
    evidence: 'Added next() in src/series.js; test/series.test.js asserts 1 then 2.',
    commit: head,
    tests: [
      { criterion_id: 'AC-001', test_ref: 'test/series.test.js > series' },
      { criterion_id: 'AC-002', test_ref: 'test/series.test.js > series' },
    ],
  });
  ok(
    !real.error && real.text.includes('"failed_before": true'),
    'a test that fails before and passes after is accepted',
    real.text,
  );

  // ---- TASK-002: delete an existing test to get to green
  ok(!(await call('start_task', { task_key: 'TASK-002' })).error, 'TASK-002 is claimed');

  // A credential written into the code: the suite is green, and it is still refused.
  const fakeKey = ['AKIA', 'E2E0', 'TEST', 'ONLY', 'KEY1'].join('');
  write(
    'src/format.js',
    `const KEY = '${fakeKey}';\nmodule.exports = { format: (s, n) => s + '/' + n };\n`,
  );
  write(
    'test/format.test.js',
    "const test = require('node:test'); const assert = require('node:assert');\n" +
      "test('format', () => { assert.ok(require('../src/format.js').format); });\n",
  );
  head = commit('format, with a key pasted in');
  const leaked = await call('complete_task', {
    task_key: 'TASK-002',
    evidence: 'Added format() in src/format.js with test/format.test.js.',
    commit: head,
    tests: [{ criterion_id: 'AC-001', test_ref: 'test/format.test.js > format' }],
  });
  ok(
    leaked.error &&
      leaked.text.includes('src/format.js:1 (AWS access key id)') &&
      !leaked.text.includes(fakeKey),
    'a credential in the change is refused, by file and line, without echoing it',
    leaked.text,
  );
  write(
    'src/format.js',
    "module.exports = { format: (s, n) => `${s}/${String(n).padStart(4, '0')}` };\n",
  );
  write(
    'test/format.test.js',
    "const test = require('node:test'); const assert = require('node:assert');\n" +
      "test('format', () => { assert.equal(require('../src/format.js').format('2026-27', 1), '2026-27/0001'); });\n",
  );
  rmSync(join(repo, 'test/smoke.test.js'));
  head = commit('format, and drop the smoke test');
  const dropped = await call('complete_task', {
    task_key: 'TASK-002',
    evidence: 'Added format() in src/format.js with test/format.test.js.',
    commit: head,
    tests: [{ criterion_id: 'AC-001', test_ref: 'test/format.test.js > format' }],
  });
  ok(
    dropped.error && dropped.text.includes('test/smoke.test.js'),
    'deleting an existing test is refused by the scope check',
    dropped.text,
  );

  // ---- put it back, finish
  write(
    'test/smoke.test.js',
    "require('node:test')('loads', () => { require('../src/series.js'); });\n",
  );
  head = commit('restore the smoke test');
  const done = await call('complete_task', {
    task_key: 'TASK-002',
    evidence: 'Added format() in src/format.js with test/format.test.js; smoke test kept.',
    commit: head,
    tests: [{ criterion_id: 'AC-001', test_ref: 'test/format.test.js > format' }],
  });
  ok(
    !done.error && done.text.includes('"spec_completed": true'),
    'the last task completes and the spec moves to DONE',
    done.text,
  );

  await client.close();

  // ---- what the gate record shows
  const db = createDb(dbPath);
  const gate = getSpecGate(db, specId);
  ok(
    gate.status === 'DONE' && gate.stages.every((s) => s.state === 'done' || s.state === 'skipped'),
    'the stage strip reads all done',
  );
  const runs = gate.tasks.flatMap((t) => t.runs);
  ok(runs.length === 5, 'all five gate runs are on the record, refused ones included', runs.length);
  ok(
    runs.filter((r) => r.proof?.failed_before === true).length >= 2,
    'proofs are stored on the runs',
  );
  ok(
    runs.some((r) => r.scope?.blocked === true),
    'the blocked scope report is stored',
  );
  ok(
    runs.some((r) => (r.secrets?.length ?? 0) > 0) && !JSON.stringify(gate).includes('E2E0TEST'),
    'the credential finding is stored, without the credential',
  );
  db.$client.close();

  // ---- the PR spec check: lock the approved spec into the repo, then judge the work as a PR
  const lockEnv = {
    ...process.env,
    SDD_DB_PATH: dbPath,
    SDD_LOCK_KEY_PATH: join(scratch, 'lock-signing.key'),
  };
  const locked = spawnSync(
    'npx',
    [
      'tsx',
      join(ROOT, 'scripts', 'spec-lock.ts'),
      specId,
      '--repo',
      repo,
      '--as',
      'e2e@example.com',
    ],
    { cwd: ROOT, encoding: 'utf8', env: lockEnv },
  );
  ok(
    locked.status === 0 && locked.stdout.includes(`.agentforge/specs/${specId}.lock.json`),
    'npm run spec:lock writes the signed lock and the public key into the repository',
    `${locked.stdout}${locked.stderr}`,
  );
  commit('lock the approved spec');
  const specCheck = (...extra: string[]) =>
    spawnSync(
      'npx',
      [
        'tsx',
        join(ROOT, 'scripts', 'spec-check.ts'),
        '--repo',
        repo,
        '--base',
        initial,
        '--test-command',
        'npm test',
        ...extra,
      ],
      { cwd: ROOT, encoding: 'utf8', env: { ...process.env, GITHUB_STEP_SUMMARY: '' } },
    );
  // The seeded tasks cite no files (the spec is greenfield), so editing the existing
  // src/series.js is outside the approved tasks: strict mode, the default, fails the PR.
  const strict = specCheck();
  ok(
    strict.status === 1 &&
      strict.stdout.includes('src/series.js: existing file the task does not cite'),
    'npm run spec:check fails the PR by default: it edits a file no approved task cites',
    `${strict.stdout}${strict.stderr}`,
  );
  const relocked = spawnSync(
    'npx',
    [
      'tsx',
      join(ROOT, 'scripts', 'spec-lock.ts'),
      specId,
      '--repo',
      repo,
      '--as',
      'e2e@example.com',
      '--allow',
      'src/**',
    ],
    { cwd: ROOT, encoding: 'utf8', env: lockEnv },
  );
  const keyId = /trusted-key input to ([0-9a-f]{16})/.exec(relocked.stdout)?.[1] ?? '';
  commit('lock again, allowing src/**');
  const passing = specCheck('--proof', '--trusted-key', keyId);
  ok(
    relocked.status === 0 &&
      passing.status === 0 &&
      passing.stdout.includes('AgentForge spec check: passed') &&
      passing.stdout.includes('failed at the merge base, pass at the head') &&
      passing.stdout.includes('the key this repository pins'),
    'locked again with --allow src/**, it passes in strict mode: pinned key, every criterion tested, fail-before proof held',
    `${relocked.stdout}${passing.stdout}${passing.stderr}`,
  );
  rmSync(join(repo, 'test/smoke.test.js'));
  commit('drop the smoke test after locking');
  const dropTest = specCheck('--scope', 'warn');
  ok(
    dropTest.status === 1 && dropTest.stdout.includes('an existing test was removed'),
    'and fails it in every mode once the PR deletes an existing test',
    `${dropTest.stdout}${dropTest.stderr}`,
  );

  // ---- drift watch: the merged spec still holds, until a later commit removes its proof
  const drift = (...extra: string[]) =>
    spawnSync(
      'npx',
      [
        'tsx',
        join(ROOT, 'scripts', 'spec-drift.ts'),
        '--repo',
        repo,
        '--test-command',
        'npm test',
        ...extra,
      ],
      {
        cwd: ROOT,
        encoding: 'utf8',
        env: { ...process.env, SDD_DB_PATH: dbPath, GITHUB_STEP_SUMMARY: '' },
      },
    );
  write(
    'test/smoke.test.js',
    "require('node:test')('loads', () => { require('../src/series.js'); });\n",
  );
  commit('restore the smoke test');
  const fresh = drift('--spec', specId);
  ok(
    fresh.status === 0 && fresh.stdout.includes('every spec still holds'),
    'npm run spec:drift reads the spec as still true, from the database, and records it',
    `${fresh.stdout}${fresh.stderr}`,
  );
  const fromLock = drift();
  ok(
    fromLock.status === 0 && fromLock.stdout.includes('every spec still holds'),
    'and from the committed lock alone, as CI would after a merge',
    `${fromLock.stdout}${fromLock.stderr}`,
  );
  rmSync(join(repo, 'test/format.test.js'));
  commit('a later change deletes the test that proved AC-001 for TASK-002');
  const stale = drift('--spec', specId);
  const recorded = (() => {
    const d = createDb(dbPath);
    const rows = d.$client
      .prepare<[string], { status: string }>(
        'SELECT status FROM drift_checks WHERE spec_id = ? ORDER BY created_at',
      )
      .all(specId);
    d.$client.close();
    return rows.map((r) => r.status);
  })();
  ok(
    stale.status === 1 &&
      stale.stdout.includes('test/format.test.js: the test that proved AC-001 is gone') &&
      recorded.join(',') === 'fresh,stale',
    'after a later commit deletes a proving test, it reports the spec stale, names the test, and keeps both verdicts',
    `${stale.stdout}${stale.stderr}${recorded.join(',')}`,
  );

  // ---- undo
  const remove = spawnSync('npx', ['tsx', join(ROOT, 'scripts', 'connect.ts'), repo, '--remove'], {
    cwd: ROOT,
    encoding: 'utf8',
  });
  const after = JSON.parse(readFileSync(join(repo, '.claude', 'settings.local.json'), 'utf8')) as {
    hooks: { PreToolUse: unknown[] };
  };
  ok(
    remove.status === 0 && after.hooks.PreToolUse.length === 0,
    'connect --remove takes the hook and the server back out',
    remove.stderr,
  );

  console.log(`\nAll ${String(step)} steps passed.`);
}

main()
  .catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  })
  .finally(() => {
    rmSync(scratch, { recursive: true, force: true });
  });
