/**
 * `npm run connect -- <repo>`: one-time setup so `claude` in that repository starts the
 * AgentForge MCP server and the edit hook by itself.
 *
 * Before this, every session needed `export SDD_DB_PATH=...` and
 * `claude --plugin-dir ...`, typed again each time. This writes four small things into the
 * target repository instead, all of them local to the developer's machine:
 *
 * - `.sdd/config.json`: the absolute database path (and optional test command), which the
 *   MCP server and the hook read when the environment does not set them;
 * - `.sdd/current-spec`: the spec pin, when `--spec` is given;
 * - `.mcp.json`: the `agentforge-sdd` server entry, which Claude Code starts on its own;
 * - `.claude/settings.local.json`: the `PreToolUse` hook, and the server marked approved so
 *   Claude Code does not ask about it at every start;
 * - `.claude/skills/sdd-implement/SKILL.md`: the implementation loop.
 *
 * Each is merged, never overwritten: another server in `.mcp.json` or another hook in the
 * settings stays exactly as it was. The new untracked files are added to the repository's
 * own `.git/info/exclude`, never to its `.gitignore`, so the setup changes no tracked file
 * and the test gate's clean-tree check still passes. A tracked `.mcp.json` is left alone,
 * because editing it would dirty the tree; the result says how to add the server instead.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SESSION_CONFIG_FILE, type SessionConfig } from './session-config.ts';

export const SERVER_NAME = 'agentforge-sdd';

/** The plugin package root, from which the server, hook and skill are referenced. */
export const PLUGIN_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

/** Marks the hook entry as ours, so a re-run replaces it and `--remove` finds it. */
const HOOK_MARKER = 'agentforge-sdd';

const MATCHER = 'Edit|Write|NotebookEdit|MultiEdit|Bash';

export interface ConnectOptions {
  readonly repo: string;
  readonly dbPath: string;
  readonly specId?: string;
  readonly testCommand?: string;
  readonly testFileCommand?: string;
  readonly scopeMode?: 'warn' | 'strict';
  /** Defaults to `process.execPath`'s name-free form, `node`, for portability. */
  readonly node?: string;
  readonly pluginRoot?: string;
}

export interface ConnectResult {
  readonly repo: string;
  readonly written: readonly string[];
  readonly skipped: readonly string[];
  readonly notes: readonly string[];
}

function git(repo: string, args: readonly string[]): string {
  return execFileSync('git', args, {
    cwd: repo,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

function isTracked(repo: string, path: string): boolean {
  try {
    git(repo, ['ls-files', '--error-unmatch', path]);
    return true;
  } catch (error) {
    if (error instanceof Error) return false;
    throw error;
  }
}

type JsonObject = Record<string, unknown>;

function isObject(value: unknown): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readJson(file: string): JsonObject {
  if (!existsSync(file)) return {};
  const parsed: unknown = JSON.parse(readFileSync(file, 'utf8'));
  if (!isObject(parsed)) throw new Error(`${file} is not a JSON object`);
  return parsed;
}

function writeJson(file: string, value: unknown): void {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);
}

/** Quotes a path for the hook's command line on POSIX shells and Windows cmd alike. */
function quoted(path: string): string {
  return `"${path.split('"').join('\\"')}"`;
}

/** Adds lines to `.git/info/exclude` that are not already there. */
function exclude(repo: string, lines: readonly string[]): void {
  const file = resolve(repo, git(repo, ['rev-parse', '--git-path', 'info/exclude']));
  const current = existsSync(file) ? readFileSync(file, 'utf8') : '';
  const have = new Set(current.split('\n').map((l) => l.trim()));
  const missing = lines.filter((l) => !have.has(l));
  if (missing.length === 0) return;
  mkdirSync(dirname(file), { recursive: true });
  const prefix = current.length > 0 && !current.endsWith('\n') ? '\n' : '';
  writeFileSync(
    file,
    `${current}${prefix}# AgentForge (npm run connect), local to this machine\n${missing.join('\n')}\n`,
  );
}

function isOurHook(entry: unknown): boolean {
  if (!isObject(entry) || !Array.isArray(entry['hooks'])) return false;
  return entry['hooks'].some(
    (h) => isObject(h) && typeof h['command'] === 'string' && h['command'].includes(HOOK_MARKER),
  );
}

/** Resolves the repository root, refusing anything that is not a git checkout. */
export function repoRoot(path: string): string {
  if (!isAbsolute(path)) throw new Error(`repository path must be absolute: ${path}`);
  if (!existsSync(path)) throw new Error(`repository not found: ${path}`);
  try {
    return git(path, ['rev-parse', '--show-toplevel']);
  } catch (error) {
    if (error instanceof Error) throw new Error(`${path} is not a git repository`);
    throw error;
  }
}

export function connectRepository(options: ConnectOptions): ConnectResult {
  const repo = repoRoot(options.repo);
  const pluginRoot = options.pluginRoot ?? PLUGIN_ROOT;
  const node = options.node ?? 'node';
  const written: string[] = [];
  const skipped: string[] = [];
  const notes: string[] = [];

  if (!isAbsolute(options.dbPath)) throw new Error('the database path must be absolute');

  // 1. Config the server and the hook read instead of the environment.
  const config: SessionConfig = {
    db_path: options.dbPath,
    ...(options.testCommand === undefined ? {} : { test_command: options.testCommand }),
    ...(options.testFileCommand === undefined
      ? {}
      : { test_file_command: options.testFileCommand }),
    ...(options.scopeMode === undefined ? {} : { scope_mode: options.scopeMode }),
  };
  writeJson(join(repo, SESSION_CONFIG_FILE), config);
  written.push(SESSION_CONFIG_FILE);

  // 2. The spec pin.
  if (options.specId !== undefined) {
    if (!/^spec_[0-9a-z]{8,}$/.test(options.specId)) {
      throw new Error(`"${options.specId}" does not look like a spec id (spec_...)`);
    }
    const pin = join(repo, '.sdd', 'current-spec');
    mkdirSync(dirname(pin), { recursive: true });
    writeFileSync(pin, `${options.specId}\n`);
    written.push(join('.sdd', 'current-spec'));
  }

  // 3. The MCP server, which Claude Code starts by itself from a project .mcp.json.
  const server = {
    command: node,
    args: [join(pluginRoot, 'src', 'bin.ts')],
  };
  if (isTracked(repo, '.mcp.json')) {
    skipped.push('.mcp.json');
    notes.push(
      '.mcp.json is tracked in this repository, so it was left alone (editing it would ' +
        'dirty the tree the test gate checks). Add the server for this machine only with: ' +
        `claude mcp add --scope local ${SERVER_NAME} -- ${node} ${quoted(server.args[0] ?? '')}`,
    );
  } else {
    const mcp = readJson(join(repo, '.mcp.json'));
    const servers = isObject(mcp['mcpServers']) ? mcp['mcpServers'] : {};
    writeJson(join(repo, '.mcp.json'), {
      ...mcp,
      mcpServers: { ...servers, [SERVER_NAME]: server },
    });
    written.push('.mcp.json');
  }

  // 4. The hook, and the server pre-approved, in the local settings file.
  const settingsFile = join(repo, '.claude', 'settings.local.json');
  const settings = readJson(settingsFile);
  const hooks = isObject(settings['hooks']) ? settings['hooks'] : {};
  const pre: unknown[] = Array.isArray(hooks['PreToolUse'])
    ? (hooks['PreToolUse'] as unknown[])
    : [];
  const hookEntry = {
    matcher: MATCHER,
    hooks: [
      {
        type: 'command',
        // The marker rides in an argument the hook ignores, so `--remove` can find it.
        command: `${node} ${quoted(join(pluginRoot, 'src', 'hook.ts'))} --${HOOK_MARKER}`,
      },
    ],
  };
  const enabled: unknown[] = Array.isArray(settings['enabledMcpjsonServers'])
    ? (settings['enabledMcpjsonServers'] as unknown[]).filter((s) => s !== SERVER_NAME)
    : [];
  writeJson(settingsFile, {
    ...settings,
    enabledMcpjsonServers: [...enabled, SERVER_NAME],
    hooks: { ...hooks, PreToolUse: [...pre.filter((e) => !isOurHook(e)), hookEntry] },
  });
  written.push(join('.claude', 'settings.local.json'));

  // 5. The skill.
  const skill = join(repo, '.claude', 'skills', 'sdd-implement', 'SKILL.md');
  mkdirSync(dirname(skill), { recursive: true });
  writeFileSync(skill, readFileSync(join(pluginRoot, 'skills', 'sdd-implement', 'SKILL.md')));
  written.push(join('.claude', 'skills', 'sdd-implement'));

  // 6. Keep all of it out of commits and out of the gate's clean-tree check.
  exclude(
    repo,
    [
      '.sdd/',
      '.claude/settings.local.json',
      '.claude/skills/sdd-implement/',
      ...(skipped.includes('.mcp.json') ? [] : ['.mcp.json']),
    ].filter((line) => !isTracked(repo, line.replace(/\/$/, ''))),
  );

  return { repo, written, skipped, notes };
}

/** Undoes `connectRepository`, leaving every other server, hook and setting in place. */
export function disconnectRepository(path: string): ConnectResult {
  const repo = repoRoot(path);
  const written: string[] = [];

  const mcpFile = join(repo, '.mcp.json');
  if (existsSync(mcpFile) && !isTracked(repo, '.mcp.json')) {
    const mcp = readJson(mcpFile);
    if (isObject(mcp['mcpServers']) && SERVER_NAME in mcp['mcpServers']) {
      const servers = Object.fromEntries(
        Object.entries(mcp['mcpServers']).filter(([name]) => name !== SERVER_NAME),
      );
      if (Object.keys(servers).length === 0 && Object.keys(mcp).length === 1) rmSync(mcpFile);
      else writeJson(mcpFile, { ...mcp, mcpServers: servers });
      written.push('.mcp.json');
    }
  }

  const settingsFile = join(repo, '.claude', 'settings.local.json');
  if (existsSync(settingsFile)) {
    const settings = readJson(settingsFile);
    const hooks = isObject(settings['hooks']) ? { ...settings['hooks'] } : {};
    if (Array.isArray(hooks['PreToolUse'])) {
      hooks['PreToolUse'] = hooks['PreToolUse'].filter((e) => !isOurHook(e));
    }
    const enabled = Array.isArray(settings['enabledMcpjsonServers'])
      ? settings['enabledMcpjsonServers'].filter((s) => s !== SERVER_NAME)
      : undefined;
    writeJson(settingsFile, {
      ...settings,
      hooks,
      ...(enabled === undefined ? {} : { enabledMcpjsonServers: enabled }),
    });
    written.push(join('.claude', 'settings.local.json'));
  }

  for (const rel of [SESSION_CONFIG_FILE, join('.claude', 'skills', 'sdd-implement')]) {
    const full = join(repo, rel);
    if (existsSync(full)) {
      rmSync(full, { recursive: true, force: true });
      written.push(rel);
    }
  }

  return { repo, written, skipped: [], notes: ['.sdd/current-spec was kept; delete it to unpin.'] };
}
