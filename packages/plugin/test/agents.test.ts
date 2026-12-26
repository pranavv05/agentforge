import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { connectRepository, disconnectRepository, SERVER_NAME } from '../src/connect.ts';
import { agentFromArgv, denial, readToolCall } from '../src/hook-dialects.ts';

/**
 * Cursor, Copilot, Codex and Gemini CLI alongside Claude Code.
 *
 * The payload readers and refusal formats are pinned here; the full flow (each agent's
 * own config file starting the server, each hook run as declared) is `npm run e2e:agents`.
 */

describe('reading each agent’s tool call', () => {
  it('classifies edits from all five agents', () => {
    for (const name of [
      'Write',
      'Edit',
      'Delete',
      'edit',
      'create',
      'apply_patch',
      'write_file',
      'replace',
    ]) {
      expect(readToolCall({ tool_name: name, cwd: '/r' }).kind).toBe('edit');
    }
  });

  it('reads shell commands from snake_case input and from Copilot’s string toolArgs', () => {
    expect(readToolCall({ tool_name: 'Shell', tool_input: { command: 'rm a' } })).toMatchObject({
      kind: 'shell',
      command: 'rm a',
    });
    expect(
      readToolCall({ toolName: 'bash', toolArgs: JSON.stringify({ command: 'ls' }), cwd: '/r' }),
    ).toMatchObject({ kind: 'shell', command: 'ls', cwd: '/r' });
    expect(
      readToolCall({ tool_name: 'run_shell_command', tool_input: { command: 'ls' } }).kind,
    ).toBe('shell');
  });

  it('takes Cursor’s workspace root when no cwd is sent, and leaves reads alone', () => {
    expect(readToolCall({ tool_name: 'Read', workspace_roots: ['/w'] })).toMatchObject({
      kind: 'other',
      cwd: '/w',
    });
    expect(readToolCall('not json').kind).toBe('other');
  });
});

describe('refusing in each agent’s own form', () => {
  it('exits 2 for the agents that honour it, and 0 with a decision for Copilot', () => {
    expect(denial('claude', 'no').exitCode).toBe(2);
    expect(JSON.parse(denial('codex', 'no').stdout).hookSpecificOutput.permissionDecision).toBe(
      'deny',
    );
    expect(JSON.parse(denial('cursor', 'no').stdout).permission).toBe('deny');
    expect(denial('copilot', 'no')).toMatchObject({ exitCode: 0 });
    expect(JSON.parse(denial('copilot', 'no').stdout)).toEqual({
      permissionDecision: 'deny',
      permissionDecisionReason: 'no',
    });
    expect(denial('gemini', 'no')).toEqual({ stdout: '', stderr: 'no\n', exitCode: 2 });
  });

  it('defaults to Claude Code, so existing setups keep working', () => {
    expect(agentFromArgv(['--agentforge-sdd'])).toBe('claude');
    expect(agentFromArgv(['--agentforge-sdd', '--agent', 'gemini'])).toBe('gemini');
    expect(agentFromArgv(['--agent', 'nonsense'])).toBe('claude');
  });
});

let repo: string;
const DB = '/abs/agentforge.db';
const git = (...args: string[]): string =>
  execFileSync(
    'git',
    ['-c', 'user.name=T', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args],
    { cwd: repo, encoding: 'utf8' },
  ).trim();
const read = (rel: string): Record<string, unknown> =>
  JSON.parse(readFileSync(join(repo, rel), 'utf8')) as Record<string, unknown>;
const put = (rel: string, contents: string): void => {
  mkdirSync(join(repo, rel, '..'), { recursive: true });
  writeFileSync(join(repo, rel), contents);
};

beforeEach(() => {
  repo = mkdtempSync(join(tmpdir(), 'agentforge-agents-'));
  git('init', '-q');
  put('README.md', '# app\n');
  git('add', '-A');
  git('commit', '-q', '-m', 'init');
});

afterEach(() => {
  rmSync(repo, { recursive: true, force: true });
});

describe('connect for every agent', () => {
  it('writes each agent’s own files and keeps the tree clean', () => {
    connectRepository({
      repo,
      dbPath: DB,
      agents: ['claude', 'cursor', 'copilot', 'codex', 'gemini'],
    });
    for (const file of [
      '.mcp.json',
      '.claude/settings.local.json',
      '.cursor/mcp.json',
      '.cursor/hooks.json',
      '.github/hooks/agentforge-sdd.json',
      '.codex/config.toml',
      '.codex/hooks.json',
      '.gemini/settings.json',
    ]) {
      expect(existsSync(join(repo, file)), file).toBe(true);
    }
    expect(git('status', '--porcelain')).toBe('');
    expect(JSON.stringify(read('.cursor/hooks.json'))).toContain('--agent cursor');
    expect(readFileSync(join(repo, '.codex/config.toml'), 'utf8')).toContain(
      `[mcp_servers.${SERVER_NAME}]`,
    );
  });

  it('merges with each agent’s existing settings and is the same on a second run', () => {
    put('.cursor/mcp.json', JSON.stringify({ mcpServers: { github: { command: 'gh-mcp' } } }));
    put(
      '.gemini/settings.json',
      JSON.stringify({
        theme: 'dark',
        hooks: { BeforeTool: [{ matcher: 'x', hooks: [{ type: 'command', command: 'mine' }] }] },
      }),
    );
    put('.codex/config.toml', 'model = "o5"\n\n[mcp_servers.docs]\ncommand = "docs-mcp"\n');
    const agents = ['cursor', 'gemini', 'codex'] as const;
    connectRepository({ repo, dbPath: DB, agents });
    const first = ['.cursor/mcp.json', '.gemini/settings.json', '.codex/config.toml'].map((f) =>
      readFileSync(join(repo, f), 'utf8'),
    );
    connectRepository({ repo, dbPath: DB, agents });
    const second = ['.cursor/mcp.json', '.gemini/settings.json', '.codex/config.toml'].map((f) =>
      readFileSync(join(repo, f), 'utf8'),
    );
    expect(second).toEqual(first);
    expect(Object.keys(read('.cursor/mcp.json')['mcpServers'] as object)).toEqual([
      'github',
      SERVER_NAME,
    ]);
    expect(read('.gemini/settings.json')['theme']).toBe('dark');
    expect(JSON.stringify(read('.gemini/settings.json'))).toContain('"mine"');
    expect(first[2]).toContain('model = "o5"');
    expect(first[2]?.match(/agentforge-sdd\]/g)?.length).toBe(1);
  });

  it('leaves a tracked agent file alone and says what to add by hand', () => {
    put('.cursor/mcp.json', JSON.stringify({ mcpServers: {} }));
    git('add', '-A');
    git('commit', '-q', '-m', 'team cursor config');
    const result = connectRepository({ repo, dbPath: DB, agents: ['cursor'] });
    expect(result.skipped).toContain(join('.cursor', 'mcp.json'));
    expect(git('status', '--porcelain')).toBe('');
  });

  it('refuses an unknown agent', () => {
    expect(() => connectRepository({ repo, dbPath: DB, agents: ['notepad' as never] })).toThrow(
      /unknown agent/,
    );
  });

  it('is undone by disconnect, keeping every other server, hook and setting', () => {
    put('.cursor/mcp.json', JSON.stringify({ mcpServers: { github: { command: 'gh-mcp' } } }));
    put('.codex/config.toml', 'model = "o5"\n');
    put('.gemini/settings.json', JSON.stringify({ theme: 'dark' }));
    connectRepository({
      repo,
      dbPath: DB,
      agents: ['claude', 'cursor', 'copilot', 'codex', 'gemini'],
    });
    disconnectRepository(repo);
    expect(read('.cursor/mcp.json')).toEqual({ mcpServers: { github: { command: 'gh-mcp' } } });
    expect(readFileSync(join(repo, '.codex/config.toml'), 'utf8')).toBe('model = "o5"\n');
    expect(read('.gemini/settings.json')['theme']).toBe('dark');
    expect(JSON.stringify(read('.gemini/settings.json'))).not.toContain(SERVER_NAME);
    for (const gone of [
      '.cursor/hooks.json',
      '.codex/hooks.json',
      '.github/hooks/agentforge-sdd.json',
    ]) {
      expect(existsSync(join(repo, gone)), gone).toBe(false);
    }
  });
});
