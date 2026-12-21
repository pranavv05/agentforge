import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { connectRepository, disconnectRepository, SERVER_NAME } from '../src/connect.ts';
import { applySessionConfig, readSessionConfig } from '../src/session-config.ts';

/**
 * One-time setup of a repository, against real git checkouts.
 *
 * The whole flow (connect, start the server from .mcp.json with nothing exported, hook
 * refusals, the gate) runs end to end in `npm run e2e:implement`, which CI runs too. These
 * cases pin the merge rules: nothing that was already in the repository is lost.
 */

let repo: string;
const DB = '/abs/agentforge.db';

function git(...args: string[]): string {
  return execFileSync(
    'git',
    ['-c', 'user.name=T', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args],
    { cwd: repo, encoding: 'utf8' },
  ).trim();
}

function json(path: string): Record<string, unknown> {
  return JSON.parse(readFileSync(join(repo, path), 'utf8')) as Record<string, unknown>;
}

beforeEach(() => {
  repo = mkdtempSync(join(tmpdir(), 'agentforge-connect-'));
  git('init', '-q');
  writeFileSync(join(repo, 'README.md'), '# app\n');
  git('add', '-A');
  git('commit', '-q', '-m', 'init');
});

afterEach(() => {
  rmSync(repo, { recursive: true, force: true });
});

describe('connectRepository', () => {
  it('writes the config, pin, server, hook and skill, and leaves the tree clean', () => {
    const result = connectRepository({
      repo,
      dbPath: DB,
      specId: 'spec_abcdefgh12',
      testCommand: 'npm test',
    });

    expect(result.skipped).toEqual([]);
    expect(readSessionConfig(repo)).toEqual({ db_path: DB, test_command: 'npm test' });
    expect(readFileSync(join(repo, '.sdd', 'current-spec'), 'utf8').trim()).toBe('spec_abcdefgh12');
    const servers = json('.mcp.json')['mcpServers'] as Record<string, { args: string[] }>;
    expect(servers[SERVER_NAME]?.args[0]).toMatch(/plugin[\\/]src[\\/]bin\.ts$/);
    const settings = json('.claude/settings.local.json');
    expect(settings['enabledMcpjsonServers']).toEqual([SERVER_NAME]);
    expect(JSON.stringify(settings['hooks'])).toContain('hook.ts');
    expect(existsSync(join(repo, '.claude', 'skills', 'sdd-implement', 'SKILL.md'))).toBe(true);
    // Nothing to commit: the test gate's clean-tree check is unaffected.
    expect(git('status', '--porcelain')).toBe('');
  });

  it('merges with an existing .mcp.json and settings instead of overwriting them', () => {
    writeFileSync(
      join(repo, '.mcp.json'),
      JSON.stringify({ mcpServers: { other: { command: 'x' } } }),
    );
    mkdirSync(join(repo, '.claude'));
    writeFileSync(
      join(repo, '.claude', 'settings.local.json'),
      JSON.stringify({
        model: 'keep-me',
        hooks: { PreToolUse: [{ matcher: 'Read', hooks: [{ type: 'command', command: 'mine' }] }] },
      }),
    );

    connectRepository({ repo, dbPath: DB });
    connectRepository({ repo, dbPath: DB }); // twice: no duplicate hook

    expect(Object.keys(json('.mcp.json')['mcpServers'] as object).sort()).toEqual([
      SERVER_NAME,
      'other',
    ]);
    const settings = json('.claude/settings.local.json');
    expect(settings['model']).toBe('keep-me');
    const pre = (settings['hooks'] as { PreToolUse: unknown[] }).PreToolUse;
    expect(pre).toHaveLength(2);
  });

  it('leaves a tracked .mcp.json alone and says how to add the server instead', () => {
    writeFileSync(join(repo, '.mcp.json'), JSON.stringify({ mcpServers: {} }));
    git('add', '-A');
    git('commit', '-q', '-m', 'team mcp');

    const result = connectRepository({ repo, dbPath: DB });
    expect(result.skipped).toEqual(['.mcp.json']);
    expect(result.notes[0]).toContain('claude mcp add --scope local');
    expect(git('status', '--porcelain')).toBe('');
  });

  it('refuses a relative database path, a bad spec id and a folder that is not a repo', () => {
    expect(() => connectRepository({ repo, dbPath: 'data/x.db' })).toThrow(/absolute/);
    expect(() => connectRepository({ repo, dbPath: DB, specId: 'nope' })).toThrow(/spec id/);
    const plain = mkdtempSync(join(tmpdir(), 'agentforge-plain-'));
    try {
      expect(() => connectRepository({ repo: plain, dbPath: DB })).toThrow(/not a git repository/);
    } finally {
      rmSync(plain, { recursive: true, force: true });
    }
  });

  it('is undone by disconnectRepository, keeping everything else', () => {
    writeFileSync(
      join(repo, '.mcp.json'),
      JSON.stringify({ mcpServers: { other: { command: 'x' } } }),
    );
    connectRepository({ repo, dbPath: DB, specId: 'spec_abcdefgh12' });
    disconnectRepository(repo);

    expect(Object.keys(json('.mcp.json')['mcpServers'] as object)).toEqual(['other']);
    const settings = json('.claude/settings.local.json');
    expect((settings['hooks'] as { PreToolUse: unknown[] }).PreToolUse).toEqual([]);
    expect(settings['enabledMcpjsonServers']).toEqual([]);
    expect(existsSync(join(repo, '.sdd', 'config.json'))).toBe(false);
    expect(existsSync(join(repo, '.sdd', 'current-spec'))).toBe(true);
  });
});

describe('session config', () => {
  it('fills only what the environment leaves unset', () => {
    connectRepository({ repo, dbPath: DB, testCommand: 'npm test', scopeMode: 'strict' });
    const env: Record<string, string | undefined> = {
      SDD_TEST_COMMAND: 'pytest',
      SDD_DB_PATH: '${SDD_DB_PATH}',
    };
    const applied = applySessionConfig(repo, env);
    expect(env['SDD_TEST_COMMAND']).toBe('pytest');
    expect(env['SDD_DB_PATH']).toBe(DB);
    expect(env['SDD_SCOPE_MODE']).toBe('strict');
    expect(applied.sort()).toEqual(['SDD_DB_PATH', 'SDD_SCOPE_MODE']);
  });

  it('refuses a config that would silently point somewhere wrong', () => {
    mkdirSync(join(repo, '.sdd'));
    const bad = (value: unknown) => {
      writeFileSync(join(repo, '.sdd', 'config.json'), JSON.stringify(value));
      return () => readSessionConfig(repo);
    };
    expect(bad({ db_path: 'relative.db' })).toThrow(/absolute/);
    expect(bad({ scope_mode: 'loose' })).toThrow(/scope_mode/);
    expect(bad({ proof: 'maybe' })).toThrow(/proof/);
    expect(bad({ db_path: 3 })).toThrow(/string/);
    expect(bad([1])).toThrow(/object/);
    expect(readSessionConfig(join(repo, 'nowhere'))).toEqual({});
  });
});
