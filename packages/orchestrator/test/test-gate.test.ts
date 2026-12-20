import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  assertSafeTestPath,
  createGitTestGate,
  defaultFileCommand,
  findSecret,
  isTestPath,
  testFileOf,
} from '../src/index.ts';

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

/**
 * Scope and fail-before proof, against real commits.
 *
 * The "runner" is a tiny Node script that requires each test file it is given and exits 1
 * if any throws, so whether a test passes is decided by real code at a real commit.
 */
describe('scope report and fail-before proof', () => {
  const RUNNER =
    "for (const f of process.argv.slice(2)) { try { require(require('path').resolve(f)); } catch (e) { console.log('FAIL ' + f + ': ' + e.message); process.exit(1); } } console.log('PASS');";
  const SUITE = 'node runner.js test/gst.test.js';
  const FILES = 'node runner.js {files}';
  const GST_TEST = [{ criterionId: 'AC-001', testRef: 'test/gst.test.js > validates' }];
  const ASSERTS_VALIDATE =
    "const g = require('../src/gst.js'); if (typeof g.validate !== 'function' || g.validate('') !== false) throw new Error('validate missing');\n";

  function baseRepo(): string {
    write('runner.js', RUNNER);
    write('src/gst.js', 'module.exports = {};\n');
    write('src/other.js', 'module.exports = 1;\n');
    write('test/old.test.js', '// an older test\n');
    write('test/gst.test.js', '// placeholder\n');
    return commitAll('start');
  }

  function gate(options: { scopeMode?: 'warn' | 'strict'; proof?: boolean } = {}) {
    return createGitTestGate({ repoDir: repo, command: SUITE, fileCommand: FILES, ...options });
  }

  function worktrees(): number {
    return git('worktree', 'list')
      .split('\n')
      .filter((l) => l.trim().length > 0).length;
  }

  it('holds when the named test fails at the start commit and passes after the change', () => {
    const start = baseRepo();
    write('src/gst.js', 'module.exports = { validate: (v) => v.length > 0 };\n');
    write('test/gst.test.js', ASSERTS_VALIDATE);
    const head = commitAll('add validate');

    const run = gate().verify({ commit: head, tests: GST_TEST, startCommit: start });

    expect(run.passed).toBe(true);
    expect(run.proof?.failed_before).toBe(true);
    expect(run.proof?.exit_code).toBe(1);
    expect(run.proof?.after_exit_code).toBe(0);
    expect(run.proof?.reason).toBeNull();
    expect(run.proof?.output_tail).toContain('validate missing');
    // The throwaway worktree is gone again; the developer's checkout is the only one.
    expect(worktrees()).toBe(1);
  });

  it('refuses a test that already passed before the change', () => {
    const start = baseRepo();
    write('test/gst.test.js', '// asserts nothing\n');
    write('src/gst.js', 'module.exports = { validate: () => true };\n');
    const head = commitAll('a test that tests nothing');

    const run = gate().verify({ commit: head, tests: GST_TEST, startCommit: start });

    expect(run.passed).toBe(true);
    expect(run.proof?.failed_before).toBe(false);
    expect(run.proof?.exit_code).toBe(0);
    expect(run.proof?.reason).toContain('already passed before the change');
  });

  it('does not count a command that cannot run as "failed before"', () => {
    const start = baseRepo();
    write('src/gst.js', 'module.exports = { validate: (v) => v.length > 0 };\n');
    write('test/gst.test.js', ASSERTS_VALIDATE);
    const head = commitAll('add validate');

    const run = createGitTestGate({
      repoDir: repo,
      command: SUITE,
      fileCommand: 'definitely-not-a-command-xyz {files}',
    }).verify({ commit: head, tests: GST_TEST, startCommit: start });

    expect(run.proof?.failed_before).toBe(false);
    expect(run.proof?.reason).toContain('could not run');
  });

  it('skips the proof when the suite fails, and when it is switched off', () => {
    const start = baseRepo();
    write('src/gst.js', 'module.exports = { validate: (v) => v.length > 0 };\n');
    write('test/gst.test.js', ASSERTS_VALIDATE);
    const head = commitAll('add validate');

    expect(
      gate({ proof: false }).verify({ commit: head, tests: GST_TEST, startCommit: start }).proof,
    ).toBeNull();

    write('test/gst.test.js', "throw new Error('red');\n");
    const red = commitAll('break it');
    const run = gate().verify({ commit: red, tests: GST_TEST, startCommit: start });
    expect(run.passed).toBe(false);
    expect(run.proof).toBeNull();
  });

  it('skips scope and proof without a start commit', () => {
    baseRepo();
    write('src/gst.js', 'module.exports = { validate: (v) => v.length > 0 };\n');
    write('test/gst.test.js', ASSERTS_VALIDATE);
    const head = commitAll('add validate');
    const run = gate().verify({ commit: head, tests: GST_TEST });
    expect(run.scope).toBeNull();
    expect(run.proof).toBeNull();
  });

  it('marks each changed file in or out of scope, and only records in warn mode', () => {
    const start = baseRepo();
    write('src/gst.js', 'module.exports = { validate: (v) => v.length > 0 };\n');
    write('src/new.js', 'module.exports = 2;\n');
    write('src/other.js', 'module.exports = 3;\n');
    write('test/gst.test.js', ASSERTS_VALIDATE);
    const head = commitAll('change');

    const run = gate({ proof: false }).verify({
      commit: head,
      tests: GST_TEST,
      startCommit: start,
      citedFiles: ['src/gst.js'],
    });

    const byPath = new Map(run.scope?.files.map((f) => [f.path, f]));
    expect(byPath.get('src/gst.js')).toMatchObject({ in_scope: true, reason: 'cited by the task' });
    expect(byPath.get('src/new.js')).toMatchObject({ change: 'added', in_scope: true });
    expect(byPath.get('test/gst.test.js')).toMatchObject({ in_scope: true });
    expect(byPath.get('src/other.js')).toMatchObject({ change: 'modified', in_scope: false });
    expect(run.scope?.mode).toBe('warn');
    expect(run.scope?.blocked).toBe(false);
  });

  it('refuses out-of-scope files in strict mode, but not files an earlier task changed', () => {
    const start = baseRepo();
    write('src/other.js', 'module.exports = 3;\n');
    write('src/gst.js', 'module.exports = { validate: (v) => v.length > 0 };\n');
    write('test/gst.test.js', ASSERTS_VALIDATE);
    const head = commitAll('change');

    const strict = gate({ scopeMode: 'strict', proof: false });
    const blocked = strict.verify({
      commit: head,
      tests: GST_TEST,
      startCommit: start,
      citedFiles: ['src/gst.js'],
    });
    expect(blocked.scope?.blocked).toBe(true);

    const allowed = strict.verify({
      commit: head,
      tests: GST_TEST,
      startCommit: start,
      citedFiles: ['src/gst.js'],
      earlierFiles: ['src/other.js'],
    });
    expect(allowed.scope?.blocked).toBe(false);
    expect(allowed.scope?.files.find((f) => f.path === 'src/other.js')?.reason).toBe(
      'changed by an earlier task of this spec',
    );
  });

  it('refuses a deleted test in every mode', () => {
    const start = baseRepo();
    rmSync(join(repo, 'test/old.test.js'));
    write('src/gst.js', 'module.exports = { validate: (v) => v.length > 0 };\n');
    write('test/gst.test.js', ASSERTS_VALIDATE);
    const head = commitAll('drop a test');

    const run = gate({ proof: false }).verify({
      commit: head,
      tests: GST_TEST,
      startCommit: start,
    });
    expect(run.scope?.blocked).toBe(true);
    expect(run.scope?.files.find((f) => f.path === 'test/old.test.js')).toMatchObject({
      change: 'deleted',
      in_scope: false,
    });
  });

  it('refuses when history under the task was rewritten', () => {
    baseRepo();
    git('checkout', '-q', '-b', 'side');
    write('src/side.js', '1;\n');
    const side = commitAll('side');
    git('checkout', '-q', '-');
    write('src/gst.js', 'module.exports = { validate: (v) => v.length > 0 };\n');
    write('test/gst.test.js', ASSERTS_VALIDATE);
    const head = commitAll('main');

    expect(() => gate().verify({ commit: head, tests: GST_TEST, startCommit: side })).toThrow(
      /history under the task was rewritten/,
    );
    expect(() =>
      gate().verify({ commit: head, tests: GST_TEST, startCommit: 'f'.repeat(40) }),
    ).toThrow(/is not in this repository/);
  });

  it('derives a file command from the suite command', () => {
    expect(defaultFileCommand('npm test')).toBe('npm test -- {files}');
    expect(defaultFileCommand('npm run test')).toBe('npm run test -- {files}');
    expect(defaultFileCommand('npx vitest run')).toBe('npx vitest run {files}');
    expect(defaultFileCommand('pytest -q')).toBe('pytest -q {files}');
    expect(defaultFileCommand('make test FILES="{files}"')).toBe('make test FILES="{files}"');
  });

  it('recognises test files by the common conventions', () => {
    for (const p of [
      'test/a.js',
      'src/a.test.ts',
      'pkg/__tests__/x.js',
      'a.spec.tsx',
      'tests/test_gst.py',
    ]) {
      expect(isTestPath(p)).toBe(true);
    }
    for (const p of ['src/a.ts', 'src/testing.ts', 'README.md']) expect(isTestPath(p)).toBe(false);
  });
});

describe('secrets in the added lines', () => {
  // Built at runtime so no credential-shaped literal sits in this repository's source.
  const AWS = ['AKIA', 'Z'.repeat(4), '7'.repeat(4), 'QWERTYUI'].join('');
  const KEY_BLOCK = ['-----BEGIN', 'RSA PRIVATE KEY-----'].join(' ');
  const SUITE = `node -e "process.exit(0)"`;
  const TEST = [{ criterionId: 'AC-001', testRef: 'test/gst.test.js > validates' }];

  it('finds a credential on an added line, by path and line, without keeping it', () => {
    write('src/config.js', 'module.exports = {};\n');
    const start = commitAll('start');
    write('src/config.js', `module.exports = {\n  region: 'ap-south-1',\n  key: '${AWS}',\n};\n`);
    write('deploy/id_rsa', `${KEY_BLOCK}\nabc\n`);
    const head = commitAll('leak');

    const run = createGitTestGate({ repoDir: repo, command: SUITE, proof: false }).verify({
      commit: head,
      tests: TEST,
      startCommit: start,
    });

    expect(run.secrets).toEqual([
      { path: 'deploy/id_rsa', line: 1, kind: 'private key', preview: '----…' },
      { path: 'src/config.js', line: 3, kind: 'AWS access key id', preview: 'AKIA…' },
    ]);
    // The value never reaches the record.
    expect(JSON.stringify(run)).not.toContain(AWS);
  });

  it('ignores a credential that was already there, and lines that were removed', () => {
    write('src/config.js', `const key = '${AWS}';\n`);
    const start = commitAll('pre-existing');
    write('src/config.js', `const key = process.env.KEY;\n`);
    const head = commitAll('remove it');

    const run = createGitTestGate({ repoDir: repo, command: SUITE, proof: false }).verify({
      commit: head,
      tests: TEST,
      startCommit: start,
    });
    expect(run.secrets).toEqual([]);
  });

  it('does not scan without a start commit', () => {
    const head = commitAll('only');
    const run = createGitTestGate({ repoDir: repo, command: SUITE }).verify({
      commit: head,
      tests: TEST,
    });
    expect(run.secrets).toBeNull();
  });

  it('recognises the vendor shapes and leaves ordinary text alone', () => {
    const gh = ['ghp', '_', 'a'.repeat(36)].join('');
    expect(findSecret(`token: ${gh}`)?.kind).toBe('GitHub token');
    expect(findSecret(`'${['sk', 'ant', 'api03', 'x'.repeat(24)].join('-')}'`)?.kind).toBe(
      'Anthropic API key',
    );
    expect(findSecret(['rzp', 'live', 'A'.repeat(14)].join('_'))?.kind).toBe('Razorpay live key');
    for (const ok of [
      'password = "hunter2"',
      'const AKIA = 1',
      'sk-short',
      'see AIza in the docs',
    ]) {
      expect(findSecret(ok)).toBeNull();
    }
  });
});
