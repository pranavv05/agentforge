import { spawnSync, execFileSync } from 'node:child_process';
import { isAbsolute, posix, relative } from 'node:path';
import { ValidationError } from '@agentforge/contract';

/**
 * The test gate: a task is complete only when the repository's tests pass on the commit
 * the agent says contains the work.
 *
 * Before this existed, `completeTask` accepted any non-empty evidence string, so the agent
 * that wrote the code also decided whether the code was done. That is the "agents mark
 * their own homework" problem, and it is the one claim a reviewer can make that the rest
 * of the governance layer does not answer. The gate moves the decision to deterministic
 * code: git says which commit is HEAD and whether anything is uncommitted, the test
 * command's exit code says pass or fail, and neither can be argued with.
 *
 * ## What it proves, and what it does not
 *
 * Proves: at the recorded 40-character commit, with a clean working tree, the configured
 * test command exited 0; and every acceptance criterion the task verifies was mapped by
 * the agent to a test file that exists in that commit.
 *
 * Does not prove: that the named test actually exercises its criterion. A test file can
 * exist and pass while asserting nothing about the criterion. Closing that needs a
 * fail-before/pass-after check (run the named test on the parent commit and require it to
 * fail), which is the next step and is deliberately not claimed here.
 */

/** One acceptance criterion and the test the agent says covers it. */
export interface TestRef {
  readonly criterionId: string;
  /**
   * A repository-relative test file, optionally followed by ` > ` and a test name:
   * `packages/billing/test/gst.test.ts > rejects a missing GSTIN`.
   */
  readonly testRef: string;
}

/** The outcome of one gate run. Recorded whether it passed or not. */
export interface GateRun {
  /** Full 40-character hash of HEAD when the tests ran. */
  readonly commit: string;
  readonly command: string;
  /** Null when the process was killed (timeout or signal) before exiting. */
  readonly exitCode: number | null;
  readonly passed: boolean;
  readonly outputTail: string;
  readonly durationMs: number;
}

export interface GateRequest {
  /** The commit the agent says holds its work: a full hash or an abbreviation of HEAD. */
  readonly commit: string;
  readonly tests: readonly TestRef[];
}

/**
 * The gate, as the orchestrator sees it.
 *
 * Injected rather than imported so the orchestrator's own tests stay fast and offline; the
 * real implementation (`createGitTestGate`) is exercised against a real git repository and
 * a real subprocess in `test/test-gate.test.ts`, because a gate tested only through a stub
 * would prove nothing about the gate.
 *
 * `verify` throws a `ValidationError` when the request cannot be checked at all (wrong
 * commit, dirty tree, a named test file that is not in the commit). It returns a `GateRun`
 * with `passed: false` when the tests ran and failed — that is a result, not an error, and
 * it is recorded.
 */
export interface TestGate {
  verify(request: GateRequest): GateRun;
}

export interface GitTestGateOptions {
  /** The repository the implementing agent is working in. */
  readonly repoDir: string;
  /** A shell command, set by the developer (never by the agent), e.g. `npm test`. */
  readonly command: string;
  readonly timeoutMs?: number;
  /**
   * Paths the cleanliness check ignores: the session pin and the AgentForge database,
   * which can live in the working tree but are not part of the change. Absolute paths
   * are made relative to the repository root; relative ones are taken as already so.
   * Anything outside the repository is dropped.
   */
  readonly ignorePaths?: readonly string[];
}

export const DEFAULT_TEST_TIMEOUT_MS = 10 * 60 * 1000;

/** How much output a refusal carries. Enough to see the failing assertion, not a log. */
const OUTPUT_TAIL_CHARS = 4000;

const COMMIT_PATTERN = /^[0-9a-f]{7,40}$/;

/** Splits a test reference into its file part. */
export function testFileOf(testRef: string): string {
  const separator = testRef.indexOf(' > ');
  return (separator === -1 ? testRef : testRef.slice(0, separator)).trim();
}

/**
 * Refuses a test path that could point outside the repository or is not a plain relative
 * path. The agent writes these, so they are untrusted input like any tool argument.
 */
export function assertSafeTestPath(file: string): void {
  const normalised = posix.normalize(file);
  if (
    file.length === 0 ||
    file.includes('\\') ||
    file.includes('\0') ||
    posix.isAbsolute(file) ||
    /^[A-Za-z]:/.test(file) ||
    normalised.startsWith('../') ||
    normalised === '..' ||
    normalised !== file
  ) {
    throw new ValidationError(
      `test reference "${file}" must be a plain repository-relative path using forward slashes`,
      { test_file: file },
    );
  }
}

function git(repoDir: string, args: readonly string[]): string {
  return execFileSync('git', args, {
    cwd: repoDir,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

/** True when `git cat-file -e <commit>:<path>` finds the blob. */
function existsInCommit(repoDir: string, commit: string, file: string): boolean {
  const result = spawnSync('git', ['cat-file', '-e', `${commit}:${file}`], {
    cwd: repoDir,
    stdio: 'ignore',
  });
  return result.status === 0;
}

/**
 * Paths that differ from HEAD, including untracked files, minus the ignored ones.
 *
 * Parsed from `-z` output so a path with spaces or quotes is read exactly. A rename or
 * copy entry is followed by its original path, which is skipped.
 */
function dirtyPaths(repoDir: string, ignore: readonly string[]): string[] {
  const raw = git(repoDir, ['status', '--porcelain=v1', '-z', '--untracked-files=all']);
  const entries = raw.split('\0');
  const dirty: string[] = [];

  for (let i = 0; i < entries.length; i += 1) {
    const entry = entries[i] ?? '';
    if (entry.length < 4) continue;
    const status = entry.slice(0, 2);
    const path = entry.slice(3);
    if (status.startsWith('R') || status.startsWith('C')) i += 1;

    const ignored = ignore.some(
      (prefix) => path === prefix || path.startsWith(prefix.endsWith('/') ? prefix : `${prefix}/`),
    );
    if (!ignored) dirty.push(path);
  }

  return dirty;
}

function tail(text: string): string {
  return text.length <= OUTPUT_TAIL_CHARS ? text : `…${text.slice(-OUTPUT_TAIL_CHARS)}`;
}

/**
 * The real gate: git for the commit and cleanliness, a subprocess for the tests.
 *
 * Every git call uses `execFile`, never a shell, because the commit and paths come from
 * the agent. The test command does run through a shell, because it is the developer's own
 * configuration (`SDD_TEST_COMMAND`), exactly as `npm test` would.
 */
export function createGitTestGate(options: GitTestGateOptions): TestGate {
  const { command } = options;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TEST_TIMEOUT_MS;

  if (command.trim().length === 0) {
    throw new ValidationError('the test gate needs a test command; set SDD_TEST_COMMAND', {});
  }

  return {
    verify(request: GateRequest): GateRun {
      // Porcelain status and `<commit>:<path>` both speak in root-relative paths, so work
      // from the root even when the session started in a subdirectory.
      const repoDir = git(options.repoDir, ['rev-parse', '--show-toplevel']).trim();
      const ignore = (options.ignorePaths ?? [])
        .map((p) => (isAbsolute(p) ? relative(repoDir, p) : p).split('\\').join('/'))
        .filter((p) => p.length > 0 && !p.startsWith('../') && p !== '..');

      const claimed = request.commit.trim().toLowerCase();
      if (!COMMIT_PATTERN.test(claimed)) {
        throw new ValidationError(
          `"${request.commit}" is not a commit hash; pass the hash of the commit that holds the change`,
          { commit: request.commit },
        );
      }

      const head = git(repoDir, ['rev-parse', 'HEAD']).trim();
      if (!head.startsWith(claimed)) {
        throw new ValidationError(
          `commit ${claimed} is not HEAD (HEAD is ${head.slice(0, 12)}). Tests run against ` +
            'HEAD, so commit the change and pass that hash.',
          { commit: claimed, head },
        );
      }

      // A result on a dirty tree would describe code that is not in the recorded commit,
      // which is precisely the gap between "the agent says" and "the repository shows".
      const dirty = dirtyPaths(repoDir, ignore);
      if (dirty.length > 0) {
        const shown = dirty.slice(0, 10).join(', ');
        throw new ValidationError(
          `the working tree has uncommitted changes (${shown}${
            dirty.length > 10 ? `, and ${String(dirty.length - 10)} more` : ''
          }). Commit them first, so the test result describes commit ${head.slice(0, 12)}.`,
          { commit: head, dirty: dirty.slice(0, 50) },
        );
      }

      for (const ref of request.tests) {
        const file = testFileOf(ref.testRef);
        assertSafeTestPath(file);
        if (!existsInCommit(repoDir, head, file)) {
          throw new ValidationError(
            `the test for ${ref.criterionId}, ${file}, does not exist in commit ${head.slice(0, 12)}`,
            { criterion_id: ref.criterionId, test_file: file, commit: head },
          );
        }
      }

      const started = Date.now();
      const result = spawnSync(command, {
        cwd: repoDir,
        shell: true,
        encoding: 'utf8',
        timeout: timeoutMs,
        maxBuffer: 64 * 1024 * 1024,
        env: { ...process.env, CI: '1', SDD_GATE_COMMIT: head },
      });
      const durationMs = Date.now() - started;

      const output = [result.stdout, result.stderr].filter((s) => s.length > 0).join('\n');
      const killed = result.error !== undefined || result.signal !== null;
      const exitCode = killed ? null : result.status;
      const note =
        result.error !== undefined
          ? `\n[test gate] the command did not complete: ${result.error.message}`
          : result.signal !== null
            ? `\n[test gate] the command was killed by ${result.signal}`
            : '';

      // The run must still describe the commit it was recorded against. A test command that
      // commits, checks out or resets would otherwise produce a pass for different code.
      const after = git(repoDir, ['rev-parse', 'HEAD']).trim();
      if (after !== head) {
        throw new ValidationError(
          `HEAD moved from ${head.slice(0, 12)} to ${after.slice(0, 12)} while the tests ran, ` +
            'so the result cannot be bound to either commit',
          { before: head, after },
        );
      }

      return {
        commit: head,
        command,
        exitCode,
        passed: exitCode === 0,
        outputTail: tail(`${output}${note}`),
        durationMs,
      };
    },
  };
}
