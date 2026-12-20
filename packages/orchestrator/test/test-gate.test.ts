import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { assertSafeTestPath, createGitTestGate, testFileOf } from '../src/index.ts';

/**
 * The real test gate, against a real git repository and a real subprocess.
 *
 * A gate tested only through a stub would prove nothing about the gate, so every case
 * here builds a throwaway repository, commits to it, and lets `git` and the test command
 * decide. The "test command" is a tiny Node script whose exit code the test controls,
 * which keeps the suite fast and independent of any test runner.
 */

let repo: string;

function git(...args: string[]): string {
  return execFileSync(
    'git',
    [
      '-c',
      'user.name=AgentForge Test',
      '-c',
      'user.email=test@example.com',
      '-c',
      'commit.gpgsign=false',
      ...args,
    ],
    { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
  ).trim();
}

function write(path: string, contents: string): void {
  const full = join(repo, path);
  mkdirSync(join(full, '..'), { recursive: true });
  writeFileSync(full, contents);
}

function commitAll(message: string): string {
  git('add', '-A');
  git('commit', '-q', '-m', message);
  return git('rev-parse', 'HEAD');
}

/** A command that exits with whatever `check.txt` says: `0` passes, anything else fails. */
const COMMAND = `node -e "const c=require('fs').readFileSync('check.txt','utf8').trim(); console.log('ran with '+c); process.exit(Number(c))"`;

const TESTS = [{ criterionId: 'AC-001', testRef: 'test/gst.test.js > rejects a missing GSTIN' }];

beforeEach(() => {
  repo = mkdtempSync(join(tmpdir(), 'agentforge-gate-'));
  git('init', '-q');
  write('test/gst.test.js', '// a test file\n');
  write('check.txt', '0\n');
  write('.gitignore', 'data/\n');
});

afterEach(() => {
  rmSync(repo, { recursive: true, force: true });
});

describe('createGitTestGate', () => {
  it('passes when the command exits 0 at HEAD, and binds the run to the full hash', () => {
    const head = commitAll('feature');
    const run = createGitTestGate({ repoDir: repo, command: COMMAND }).verify({
      commit: head,
      tests: TESTS,
    });

    expect(run.passed).toBe(true);
    expect(run.exitCode).toBe(0);
    expect(run.commit).toBe(head);
    expect(run.commit).toHaveLength(40);
    expect(run.outputTail).toContain('ran with 0');
  });

  it('accepts an abbreviated hash of HEAD but records the full one', () => {
    const head = commitAll('feature');
    const run = createGitTestGate({ repoDir: repo, command: COMMAND }).verify({
      commit: head.slice(0, 8).toUpperCase(),
      tests: TESTS,
    });
    expect(run.commit).toBe(head);
  });

  it('returns a failed run, with the output, when the tests fail', () => {
    write('check.txt', '3\n');
    const head = commitAll('broken feature');

    const run = createGitTestGate({ repoDir: repo, command: COMMAND }).verify({
      commit: head,
      tests: TESTS,
    });

    // A failure is a result to record, not an exception.
    expect(run.passed).toBe(false);
    expect(run.exitCode).toBe(3);
    expect(run.outputTail).toContain('ran with 3');
  });

  it('refuses a commit that is not HEAD', () => {
    const first = commitAll('first');
    write('src/more.js', 'x\n');
    commitAll('second');

    expect(() =>
      createGitTestGate({ repoDir: repo, command: COMMAND }).verify({
        commit: first,
        tests: TESTS,
      }),
    ).toThrow(/is not HEAD/);
  });

  it('refuses something that is not a hash', () => {
    commitAll('feature');
    expect(() =>
      createGitTestGate({ repoDir: repo, command: COMMAND }).verify({
        commit: 'HEAD; rm -rf /',
        tests: TESTS,
      }),
    ).toThrow(/not a commit hash/);
  });

  it('refuses a dirty working tree, because the result would not describe the commit', () => {
    const head = commitAll('feature');
    write('src/uncommitted.js', 'not in the commit\n');

    expect(() =>
      createGitTestGate({ repoDir: repo, command: COMMAND }).verify({ commit: head, tests: TESTS }),
    ).toThrow(/uncommitted changes \(src\/uncommitted\.js\)/);
  });

  it('refuses a modified tracked file too', () => {
    const head = commitAll('feature');
    write('check.txt', '0 \n');
    expect(() =>
      createGitTestGate({ repoDir: repo, command: COMMAND }).verify({ commit: head, tests: TESTS }),
    ).toThrow(/check\.txt/);
  });

  it('ignores the session pin and the database, given relative or absolute', () => {
    const head = commitAll('feature');
    write('.sdd/current-spec', 'spec_0123456789\n');
    write('agentforge.db', 'sqlite bytes');
    write('agentforge.db-wal', 'wal bytes');

    const run = createGitTestGate({
      repoDir: repo,
      command: COMMAND,
      ignorePaths: [
        '.sdd/current-spec',
        join(repo, 'agentforge.db'),
        join(repo, 'agentforge.db-wal'),
      ],
    }).verify({ commit: head, tests: TESTS });

    expect(run.passed).toBe(true);
  });

  it('works from a subdirectory of the repository', () => {
    const head = commitAll('feature');
    const run = createGitTestGate({ repoDir: join(repo, 'test'), command: COMMAND }).verify({
      commit: head,
      tests: TESTS,
    });
    // The command runs at the root, where check.txt is.
    expect(run.passed).toBe(true);
  });

  it('refuses a named test file that is not in the commit', () => {
    const head = commitAll('feature');
    expect(() =>
      createGitTestGate({ repoDir: repo, command: COMMAND }).verify({
        commit: head,
        tests: [{ criterionId: 'AC-002', testRef: 'test/invented.test.js > made up' }],
      }),
    ).toThrow(/test for AC-002, test\/invented\.test\.js, does not exist/);
  });

  it('refuses a test file that exists on disk but was never committed', () => {
    const head = commitAll('feature');
    write('.gitignore', 'data/\nignored.test.js\n');
    commitAll('ignore it');
    write('ignored.test.js', 'on disk only\n');
    const now = git('rev-parse', 'HEAD');

    expect(head).not.toBe(now);
    expect(() =>
      createGitTestGate({ repoDir: repo, command: COMMAND }).verify({
        commit: now,
        tests: [{ criterionId: 'AC-001', testRef: 'ignored.test.js' }],
      }),
    ).toThrow(/does not exist in commit/);
  });

  it('refuses a test path that escapes the repository', () => {
    const head = commitAll('feature');
    for (const testRef of ['../outside.test.js', '/etc/passwd', 'test/../../x.js', 'C:/x.js']) {
      expect(() =>
        createGitTestGate({ repoDir: repo, command: COMMAND }).verify({
          commit: head,
          tests: [{ criterionId: 'AC-001', testRef }],
        }),
      ).toThrow(/plain repository-relative path/);
    }
  });

  it('refuses a result when the test command moves HEAD', () => {
    const head = commitAll('feature');
    const sneaky =
      'git -c user.name=x -c user.email=x@example.com -c commit.gpgsign=false commit -q --allow-empty -m sneaky';

    expect(() =>
      createGitTestGate({ repoDir: repo, command: sneaky }).verify({ commit: head, tests: TESTS }),
    ).toThrow(/HEAD moved/);
  });

  it('records a killed run as failed with no exit code', () => {
    const head = commitAll('feature');
    const run = createGitTestGate({
      repoDir: repo,
      command: 'node -e "setTimeout(() => {}, 10000)"',
      timeoutMs: 300,
    }).verify({ commit: head, tests: TESTS });

    expect(run.passed).toBe(false);
    expect(run.exitCode).toBeNull();
    expect(run.outputTail).toContain('[test gate]');
  });

  it('refuses to be built without a command', () => {
    expect(() => createGitTestGate({ repoDir: repo, command: '  ' })).toThrow(/SDD_TEST_COMMAND/);
  });
});

describe('test reference parsing', () => {
  it('takes the file part before " > "', () => {
    expect(testFileOf('a/b.test.ts > does a thing > nested')).toBe('a/b.test.ts');
    expect(testFileOf('a/b.test.ts')).toBe('a/b.test.ts');
  });

  it('accepts plain relative paths only', () => {
    expect(() => {
      assertSafeTestPath('packages/x/test/y.test.ts');
    }).not.toThrow();
    for (const bad of ['', './x.ts', 'a//b.ts', 'a\\b.ts', '..', '/x']) {
      expect(() => {
        assertSafeTestPath(bad);
      }, bad).toThrow();
    }
  });
});
