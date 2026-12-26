/**
 * Every supported agent, set up and driven the way that agent would drive it.
 *
 *   npm run e2e:agents
 *
 * One `npm run connect -- <repo> --agent all` against a throwaway repository, then for each
 * of Claude Code, Cursor, Copilot, Codex and Gemini CLI:
 *
 * 1. read the MCP server entry from that agent's own config file, start the server exactly
 *    as written there (its command, its args, the repository as cwd, no SDD_* exported),
 *    and ask it for the pinned spec;
 * 2. run the edit hook exactly as that agent's hook file declares it, with that agent's
 *    payload shape, and check the refusal arrives in the form the agent honours;
 * 3. after a task is claimed, check the same edit is allowed.
 *
 * Then `--remove` must take every one of them back out. What this cannot do is run the
 * agents themselves (they need accounts); the payloads and outputs follow each agent's
 * hook reference, cited in packages/plugin/src/hook-dialects.ts.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { createDb } from '../packages/db/src/index.ts';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const scratch = mkdtempSync(join(tmpdir(), 'agentforge-agents-'));
const repo = join(scratch, 'app');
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

const git = (...args: string[]): string =>
  execFileSync(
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
const json = (rel: string): Record<string, unknown> =>
  JSON.parse(readFileSync(join(repo, rel), 'utf8')) as Record<string, unknown>;
const noSdd = (): Record<string, string> =>
  Object.fromEntries(
    Object.entries(process.env).filter(
      (e): e is [string, string] => e[1] !== undefined && !e[0].startsWith('SDD_'),
    ),
  );

type Agent = 'claude' | 'cursor' | 'copilot' | 'codex' | 'gemini';
interface ServerEntry {
  command: string;
  args: string[];
}

/** The server each agent would start, read from that agent's own file. */
function serverFor(agent: Agent): ServerEntry {
  const pick = (file: string): ServerEntry =>
    (json(file)['mcpServers'] as Record<string, ServerEntry>)['agentforge-sdd']!;
  switch (agent) {
    case 'claude':
    case 'copilot':
      return pick('.mcp.json');
    case 'cursor':
      return pick('.cursor/mcp.json');
    case 'gemini':
      return pick('.gemini/settings.json');
    case 'codex': {
      const toml = readFileSync(join(repo, '.codex/config.toml'), 'utf8');
      const command = JSON.parse(/^command = (".*")$/m.exec(toml)?.[1] ?? '""') as string;
      const args = JSON.parse(/^args = (\[.*\])$/m.exec(toml)?.[1] ?? '[]') as string[];
      return { command, args };
    }
  }
}

/** The hook command each agent would run, read from that agent's own file. */
function hookFor(agent: Agent): string {
  interface Entry {
    command?: string;
    bash?: string;
    hooks?: { command: string }[];
  }
  const last = (entries: unknown): Entry => (entries as Entry[]).at(-1) ?? {};
  switch (agent) {
    case 'claude':
      return (
        last(
          (json('.claude/settings.local.json')['hooks'] as Record<string, unknown>)['PreToolUse'],
        ).hooks?.[0]?.command ?? ''
      );
    case 'cursor':
      return (
        last((json('.cursor/hooks.json')['hooks'] as Record<string, unknown>)['preToolUse'])
          .command ?? ''
      );
    case 'copilot':
      return (
        last(
          (json('.github/hooks/agentforge-sdd.json')['hooks'] as Record<string, unknown>)[
            'preToolUse'
          ],
        ).bash ?? ''
      );
    case 'codex':
      return (
        last((json('.codex/hooks.json')['hooks'] as Record<string, unknown>)['PreToolUse'])
          .hooks?.[0]?.command ?? ''
      );
    case 'gemini':
      return (
        last((json('.gemini/settings.json')['hooks'] as Record<string, unknown>)['BeforeTool'])
          .hooks?.[0]?.command ?? ''
      );
  }
}

/** An edit and a read-only shell command, in each agent's payload shape. */
function payloads(agent: Agent): { edit: unknown; read: unknown } {
  const file = join(repo, 'src', 'app.js');
  switch (agent) {
    case 'claude':
      return {
        edit: {
          hook_event_name: 'PreToolUse',
          cwd: repo,
          tool_name: 'Write',
          tool_input: { file_path: file, content: 'x' },
        },
        read: {
          hook_event_name: 'PreToolUse',
          cwd: repo,
          tool_name: 'Bash',
          tool_input: { command: 'ls src' },
        },
      };
    case 'cursor':
      return {
        edit: {
          hook_event_name: 'preToolUse',
          workspace_roots: [repo],
          cwd: repo,
          tool_name: 'Write',
          tool_input: { file_path: file },
        },
        read: {
          hook_event_name: 'preToolUse',
          workspace_roots: [repo],
          cwd: repo,
          tool_name: 'Shell',
          tool_input: { command: 'ls src', working_directory: repo },
        },
      };
    case 'copilot':
      return {
        edit: {
          cwd: repo,
          toolName: 'edit',
          toolArgs: JSON.stringify({ path: file, old_str: 'a', new_str: 'b' }),
        },
        read: { cwd: repo, toolName: 'bash', toolArgs: JSON.stringify({ command: 'ls src' }) },
      };
    case 'codex':
      return {
        edit: {
          hook_event_name: 'PreToolUse',
          cwd: repo,
          tool_name: 'apply_patch',
          tool_input: { command: '*** Begin Patch\n*** Update File: src/app.js\n*** End Patch' },
        },
        read: {
          hook_event_name: 'PreToolUse',
          cwd: repo,
          tool_name: 'Bash',
          tool_input: { command: 'ls src' },
        },
      };
    case 'gemini':
      return {
        edit: {
          hook_event_name: 'BeforeTool',
          cwd: repo,
          tool_name: 'write_file',
          tool_input: { file_path: file, content: 'x' },
        },
        read: {
          hook_event_name: 'BeforeTool',
          cwd: repo,
          tool_name: 'run_shell_command',
          tool_input: { command: 'ls src' },
        },
      };
  }
}

function runHook(
  command: string,
  payload: unknown,
): { code: number | null; out: string; err: string } {
  const r = spawnSync(command, {
    cwd: repo,
    shell: true,
    input: JSON.stringify(payload),
    encoding: 'utf8',
    env: noSdd(),
  });
  return { code: r.status, out: r.stdout, err: r.stderr };
}

/** Whether the result is a refusal in the form this agent honours. */
function refused(agent: Agent, r: { code: number | null; out: string; err: string }): boolean {
  const out = r.out.trim().length > 0 ? (JSON.parse(r.out) as Record<string, unknown>) : {};
  switch (agent) {
    case 'claude':
    case 'codex':
      return (
        r.code === 2 &&
        (out['hookSpecificOutput'] as Record<string, unknown> | undefined)?.[
          'permissionDecision'
        ] === 'deny'
      );
    case 'cursor':
      return r.code === 2 && out['permission'] === 'deny';
    case 'copilot':
      return (
        r.code === 0 &&
        out['permissionDecision'] === 'deny' &&
        typeof out['permissionDecisionReason'] === 'string'
      );
    case 'gemini':
      return r.code === 2 && r.err.includes('is refused') && r.out.trim() === '';
  }
}

async function withServer<T>(
  agent: Agent,
  use: (
    call: (
      name: string,
      args?: Record<string, unknown>,
    ) => Promise<{ error: boolean; text: string }>,
  ) => Promise<T>,
): Promise<T> {
  const entry = serverFor(agent);
  const client = new Client({ name: `e2e-${agent}`, version: '1.0.0' });
  await client.connect(
    new StdioClientTransport({
      command: entry.command,
      args: entry.args,
      cwd: repo,
      env: noSdd(),
      stderr: 'pipe',
    }),
  );
  try {
    return await use(async (name, args = {}) => {
      const r = (await client.callTool({ name, arguments: args })) as {
        isError?: boolean;
        content: { text: string }[];
      };
      return { error: r.isError === true, text: r.content[0]?.text ?? '' };
    });
  } finally {
    await client.close();
  }
}

async function main(): Promise<void> {
  mkdirSync(join(repo, 'src'), { recursive: true });
  git('init', '-q');
  writeFileSync(join(repo, 'src', 'app.js'), 'module.exports = {};\n');
  git('add', '-A');
  git('commit', '-q', '-m', 'initial');

  const seed = spawnSync('npx', ['tsx', join(ROOT, 'scripts', 'seed.ts')], {
    cwd: ROOT,
    encoding: 'utf8',
    env: { ...process.env, SDD_DB_PATH: dbPath, LOG_LEVEL: 'silent' },
  });
  if (seed.status !== 0) throw new Error(`seed failed: ${seed.stderr}`);
  const db = createDb(dbPath);
  const specId = db.$client
    .prepare<[], { id: string }>("SELECT id FROM specs WHERE status = 'READY_FOR_IMPLEMENTATION'")
    .get()?.id;
  db.$client.close();
  if (specId === undefined) throw new Error('the seed has no released spec');

  const connect = spawnSync(
    'npx',
    ['tsx', join(ROOT, 'scripts', 'connect.ts'), repo, '--spec', specId, '--agent', 'all'],
    {
      cwd: ROOT,
      encoding: 'utf8',
      env: { ...process.env, SDD_DB_PATH: dbPath },
    },
  );
  ok(
    connect.status === 0,
    'npm run connect --agent all sets up five agents',
    `${connect.stdout}${connect.stderr}`,
  );
  ok(
    git('status', '--porcelain') === '',
    'and leaves the working tree clean',
    git('status', '--porcelain'),
  );

  const agents: Agent[] = ['claude', 'cursor', 'copilot', 'codex', 'gemini'];
  for (const agent of agents) {
    await withServer(agent, async (call) => {
      const spec = await call('get_approved_spec');
      ok(
        !spec.error && spec.text.includes(specId),
        `${agent}: the server starts from its own config and finds the pinned spec`,
        spec.text,
      );
    });
    const hook = hookFor(agent);
    const { edit, read } = payloads(agent);
    const early = runHook(hook, edit);
    ok(
      refused(agent, early),
      `${agent}: an edit before a task is claimed is refused, in the form ${agent} honours`,
      early,
    );
    const writing = runHook(
      hook,
      JSON.parse(JSON.stringify(read).replace('ls src', 'echo x > src/app.js')),
    );
    ok(
      refused(agent, writing),
      `${agent}: a shell command that writes a file is refused too`,
      writing,
    );
    const readOnly = runHook(hook, read);
    ok(
      readOnly.code === 0 && !readOnly.out.includes('deny'),
      `${agent}: a read-only shell command is allowed`,
      readOnly,
    );
  }

  // Claim a task through one agent's server; every agent's hook then sees it.
  await withServer('cursor', async (call) => {
    const claimed = await call('start_task', { task_key: 'TASK-001' });
    ok(!claimed.error, 'a task is claimed through the MCP server', claimed.text);
  });
  for (const agent of agents) {
    const r = runHook(hookFor(agent), payloads(agent).edit);
    ok(
      r.code === 0 && !r.out.includes('deny'),
      `${agent}: the same edit is allowed once a task is claimed`,
      r,
    );
  }

  const remove = spawnSync('npx', ['tsx', join(ROOT, 'scripts', 'connect.ts'), repo, '--remove'], {
    cwd: ROOT,
    encoding: 'utf8',
  });
  const leftovers = [
    '.mcp.json',
    '.cursor/mcp.json',
    '.cursor/hooks.json',
    '.github/hooks/agentforge-sdd.json',
    '.codex/config.toml',
    '.codex/hooks.json',
    '.gemini/settings.json',
  ].filter((f) => existsSync(join(repo, f)));
  ok(
    remove.status === 0 && leftovers.length === 0,
    'connect --remove takes every agent back out',
    leftovers,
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
