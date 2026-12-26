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
import { AGENTS, type Agent } from './hook-dialects.ts';
import { SESSION_CONFIG_FILE, type SessionConfig } from './session-config.ts';

export { AGENTS, type Agent };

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
  /** Which agents to set up. Defaults to Claude Code alone, as before. */
  readonly agents?: readonly Agent[];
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

/** True for an empty array or object, or an object holding only such, at any depth. */
function isEmptyShell(value: unknown): boolean {
  if (Array.isArray(value)) return value.length === 0;
  return isObject(value) && Object.values(value).every(isEmptyShell);
}

/** A flat hook entry (Cursor's shape) whose command carries our marker. */
function isOurCommand(entry: unknown): boolean {
  return (
    isObject(entry) &&
    typeof entry['command'] === 'string' &&
    entry['command'].includes(HOOK_MARKER)
  );
}

const CODEX_BEGIN = `# >>> ${SERVER_NAME} (npm run connect)`;
const CODEX_END = `# <<< ${SERVER_NAME}`;

/** Removes our marked block from a Codex config.toml's text. */
function withoutCodexBlock(text: string): string {
  const begin = text.indexOf(CODEX_BEGIN);
  if (begin === -1) return text;
  const end = text.indexOf(CODEX_END, begin);
  const stop = end === -1 ? text.length : end + CODEX_END.length;
  return `${text.slice(0, begin)}${text.slice(stop).replace(/^\n/, '')}`;
}

/**
 * Adds the server to `.codex/config.toml` as a marked block, so a re-run replaces it and
 * `--remove` takes exactly it out. TOML is appended to rather than parsed: the block is
 * the only thing this writes, and every other table in the file stays byte for byte.
 */
function writeCodexServer(
  repo: string,
  server: { command: string; args: string[] },
  written: string[],
  skipped: string[],
  notes: string[],
  excluded: string[],
): void {
  const rel = join('.codex', 'config.toml');
  if (isTracked(repo, rel)) {
    skipped.push(rel);
    notes.push(
      `${rel} is tracked in this repository, so it was left alone. Add [mcp_servers.${SERVER_NAME}] by hand.`,
    );
    return;
  }
  const file = join(repo, rel);
  const current = existsSync(file) ? withoutCodexBlock(readFileSync(file, 'utf8')) : '';
  if (/^\[mcp_servers\.agentforge-sdd\]/m.test(current)) {
    skipped.push(rel);
    notes.push(
      `${rel} already declares [mcp_servers.${SERVER_NAME}] outside the AgentForge block; left alone.`,
    );
    return;
  }
  // JSON string literals are valid TOML basic strings for these values.
  const block = [
    CODEX_BEGIN,
    `[mcp_servers.${SERVER_NAME}]`,
    `command = ${JSON.stringify(server.command)}`,
    `args = [${server.args.map((a) => JSON.stringify(a)).join(', ')}]`,
    CODEX_END,
    '',
  ].join('\n');
  const prefix = current.length > 0 && !current.endsWith('\n') ? '\n' : '';
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `${current}${prefix}${block}`);
  written.push(rel);
  excluded.push(rel);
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

  const agents: readonly Agent[] = options.agents ?? ['claude'];
  const unknown = agents.filter((a) => !(AGENTS as readonly string[]).includes(a));
  if (unknown.length > 0) {
    throw new Error(`unknown agent ${unknown.join(', ')}; choose from ${AGENTS.join(', ')}`);
  }
  const bin = join(pluginRoot, 'src', 'bin.ts');
  const server = { command: node, args: [bin] };
  const hookCommand = (agent: Agent): string =>
    // The marker rides in an argument the hook ignores, so `--remove` can find it.
    `${node} ${quoted(join(pluginRoot, 'src', 'hook.ts'))} --${HOOK_MARKER}` +
    (agent === 'claude' ? '' : ` --agent ${agent}`);
  const excluded: string[] = ['.sdd/'];

  /** Merges into a JSON file unless the repository tracks it; returns whether it wrote. */
  const mergeJson = (rel: string, change: (current: JsonObject) => JsonObject, how: string) => {
    if (isTracked(repo, rel)) {
      skipped.push(rel);
      notes.push(
        `${rel} is tracked in this repository, so it was left alone (editing it would dirty ` +
          `the tree the test gate checks). ${how}`,
      );
      return false;
    }
    writeJson(join(repo, rel), change(readJson(join(repo, rel))));
    written.push(rel);
    excluded.push(rel);
    return true;
  };

  const mcpEntry = (current: JsonObject, key = 'mcpServers', extra: JsonObject = {}) => {
    const servers = isObject(current[key]) ? current[key] : {};
    return { ...current, [key]: { ...servers, [SERVER_NAME]: { ...extra, ...server } } };
  };

  // 3. The project .mcp.json: Claude Code starts servers from it, and Copilot reads it too.
  if (agents.includes('claude') || agents.includes('copilot')) {
    mergeJson(
      '.mcp.json',
      (mcp) => mcpEntry(mcp),
      `Add the server for this machine only with: claude mcp add --scope local ${SERVER_NAME} ` +
        `-- ${node} ${quoted(bin)}`,
    );
  }

  for (const agent of agents) {
    switch (agent) {
      case 'claude': {
        // The hook, and the server pre-approved, in the local settings file.
        mergeJson(
          join('.claude', 'settings.local.json'),
          (settings) => {
            const hooks = isObject(settings['hooks']) ? settings['hooks'] : {};
            const pre = Array.isArray(hooks['PreToolUse'])
              ? (hooks['PreToolUse'] as unknown[])
              : [];
            const enabled = Array.isArray(settings['enabledMcpjsonServers'])
              ? (settings['enabledMcpjsonServers'] as unknown[]).filter((s) => s !== SERVER_NAME)
              : [];
            return {
              ...settings,
              enabledMcpjsonServers: [...enabled, SERVER_NAME],
              hooks: {
                ...hooks,
                PreToolUse: [
                  ...pre.filter((e) => !isOurHook(e)),
                  {
                    matcher: MATCHER,
                    hooks: [{ type: 'command', command: hookCommand('claude') }],
                  },
                ],
              },
            };
          },
          'Add the PreToolUse hook to .claude/settings.local.json by hand.',
        );
        const skill = join(repo, '.claude', 'skills', 'sdd-implement', 'SKILL.md');
        mkdirSync(dirname(skill), { recursive: true });
        writeFileSync(skill, readFileSync(join(pluginRoot, 'skills', 'sdd-implement', 'SKILL.md')));
        written.push(join('.claude', 'skills', 'sdd-implement'));
        excluded.push('.claude/skills/sdd-implement/');
        break;
      }

      case 'cursor': {
        mergeJson(
          join('.cursor', 'mcp.json'),
          (mcp) => mcpEntry(mcp, 'mcpServers', { type: 'stdio' }),
          `Add ${SERVER_NAME} to Cursor's MCP settings by hand.`,
        );
        mergeJson(
          join('.cursor', 'hooks.json'),
          (file) => {
            const hooks = isObject(file['hooks']) ? file['hooks'] : {};
            const pre = Array.isArray(hooks['preToolUse'])
              ? (hooks['preToolUse'] as unknown[])
              : [];
            return {
              ...file,
              version: typeof file['version'] === 'number' ? file['version'] : 1,
              hooks: {
                ...hooks,
                preToolUse: [
                  ...pre.filter((e) => !isOurCommand(e)),
                  {
                    command: hookCommand('cursor'),
                    matcher: 'Write|Delete|Shell',
                    failClosed: true,
                  },
                ],
              },
            };
          },
          'Add the preToolUse hook to Cursor by hand.',
        );
        break;
      }

      case 'copilot': {
        // Copilot CLI and VS Code read repository hooks from .github/hooks/*.json.
        mergeJson(
          join('.github', 'hooks', `${SERVER_NAME}.json`),
          () => ({
            version: 1,
            hooks: {
              preToolUse: [{ type: 'command', bash: hookCommand('copilot'), timeoutSec: 10 }],
            },
          }),
          'Add the preToolUse hook under .github/hooks by hand.',
        );
        break;
      }

      case 'codex': {
        writeCodexServer(repo, server, written, skipped, notes, excluded);
        mergeJson(
          join('.codex', 'hooks.json'),
          (file) => {
            const hooks = isObject(file['hooks']) ? file['hooks'] : {};
            const pre = Array.isArray(hooks['PreToolUse'])
              ? (hooks['PreToolUse'] as unknown[])
              : [];
            return {
              ...file,
              hooks: {
                ...hooks,
                PreToolUse: [
                  ...pre.filter((e) => !isOurHook(e)),
                  {
                    matcher: '^(Bash|apply_patch|Edit|Write)$',
                    hooks: [{ type: 'command', command: hookCommand('codex'), timeout: 30 }],
                  },
                ],
              },
            };
          },
          'Add the PreToolUse hook to .codex/hooks.json by hand.',
        );
        notes.push(
          'Codex loads project servers and hooks only from a trusted project: trust this ' +
            'folder, then approve the hook once with /hooks.',
        );
        break;
      }

      case 'gemini': {
        mergeJson(
          join('.gemini', 'settings.json'),
          (settings) => {
            const withServer = mcpEntry(settings);
            const hooks = isObject(settings['hooks']) ? settings['hooks'] : {};
            const before = Array.isArray(hooks['BeforeTool'])
              ? (hooks['BeforeTool'] as unknown[])
              : [];
            return {
              ...withServer,
              hooks: {
                ...hooks,
                BeforeTool: [
                  ...before.filter((e) => !isOurHook(e)),
                  {
                    matcher: 'write_file|replace|run_shell_command',
                    hooks: [
                      {
                        type: 'command',
                        command: hookCommand('gemini'),
                        name: SERVER_NAME,
                        timeout: 30000,
                      },
                    ],
                  },
                ],
              },
            };
          },
          `Add ${SERVER_NAME} and the BeforeTool hook to .gemini/settings.json by hand.`,
        );
        break;
      }
    }
  }

  // Keep all of it out of commits and out of the gate's clean-tree check.
  exclude(
    repo,
    excluded
      .map((p) => p.split('\\').join('/'))
      .filter((line) => !isTracked(repo, line.replace(/\/$/, ''))),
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

  /** Rewrites an untracked JSON file, deleting it when nothing but empty shells is left. */
  const edit = (rel: string, change: (current: JsonObject) => JsonObject): void => {
    const file = join(repo, rel);
    if (!existsSync(file) || isTracked(repo, rel)) return;
    const before = readJson(file);
    const after = change(before);
    if (JSON.stringify(after) === JSON.stringify(before)) return;
    const meaningful = Object.entries(after).some(([k, v]) => k !== 'version' && !isEmptyShell(v));
    if (meaningful) writeJson(file, after);
    else rmSync(file);
    written.push(rel);
  };
  const dropServer = (current: JsonObject): JsonObject =>
    isObject(current['mcpServers'])
      ? {
          ...current,
          mcpServers: Object.fromEntries(
            Object.entries(current['mcpServers']).filter(([name]) => name !== SERVER_NAME),
          ),
        }
      : current;
  const dropHooks = (current: JsonObject, event: string, ours: (e: unknown) => boolean) => {
    const hooks = isObject(current['hooks']) ? current['hooks'] : null;
    if (hooks === null || !Array.isArray(hooks[event])) return current;
    return {
      ...current,
      hooks: { ...hooks, [event]: (hooks[event] as unknown[]).filter((e) => !ours(e)) },
    };
  };

  edit(join('.cursor', 'mcp.json'), dropServer);
  edit(join('.cursor', 'hooks.json'), (c) => dropHooks(c, 'preToolUse', isOurCommand));
  edit(join('.codex', 'hooks.json'), (c) => dropHooks(c, 'PreToolUse', isOurHook));
  edit(join('.gemini', 'settings.json'), (c) => dropHooks(dropServer(c), 'BeforeTool', isOurHook));

  const copilot = join('.github', 'hooks', `${SERVER_NAME}.json`);
  if (existsSync(join(repo, copilot)) && !isTracked(repo, copilot)) {
    rmSync(join(repo, copilot));
    written.push(copilot);
  }

  const codexConfig = join('.codex', 'config.toml');
  if (existsSync(join(repo, codexConfig)) && !isTracked(repo, codexConfig)) {
    const text = readFileSync(join(repo, codexConfig), 'utf8');
    const stripped = withoutCodexBlock(text);
    if (stripped !== text) {
      if (stripped.trim().length === 0) rmSync(join(repo, codexConfig));
      else writeFileSync(join(repo, codexConfig), stripped);
      written.push(codexConfig);
    }
  }

  return { repo, written, skipped: [], notes: ['.sdd/current-spec was kept; delete it to unpin.'] };
}
