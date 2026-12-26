import { spawnSync, execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, posix, relative } from 'node:path';
import {
  type ScopeFile,
  type ScopeReport,
  type SecretFinding,
  type TestProof,
  ValidationError,
} from '@agentforge/contract';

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
 * When the task's start commit is known (recorded by `start_task`), two more checks run:
 *
 * - **Fail-before proof.** The named test files are copied into a throwaway worktree at the
 *   start commit and run there. They must fail, and then pass at the gate commit. A test
 *   that already passed before the change does not test the change, however green it is.
 * - **Scope.** Every file changed between the start commit and the gate commit is marked in
 *   or out of the task. Deleting an existing test, or rewriting history under the task, is
 *   always refused; out-of-scope files are recorded, and refused only in `strict` mode.
 *
 * Does not prove: that a test which fails before and passes after checks the *right*
 * thing. It proves the test depends on the change; whether it matches the criterion's
 * wording is still the reviewer's call.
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
  /** Null when no start commit was recorded for the task. */
  readonly scope: ScopeReport | null;
  /** Null when no start commit was recorded, the proof is off, or the suite failed. */
  readonly proof: TestProof | null;
  /** Credential-shaped strings in the lines the task added. Null without a start commit. */
  readonly secrets: readonly SecretFinding[] | null;
}

/** True when the run allows the completion: suite green, proof held, scope not blocked. */
export function gateAllows(run: GateRun): boolean {
  return (
    run.passed &&
    (run.proof === null || run.proof.failed_before) &&
    !(run.scope?.blocked ?? false) &&
    (run.secrets?.length ?? 0) === 0
  );
}

export interface GateRequest {
  /** The commit the agent says holds its work: a full hash or an abbreviation of HEAD. */
  readonly commit: string;
  readonly tests: readonly TestRef[];
  /** HEAD when the task was claimed. Without it, scope and proof are not checked. */
  readonly startCommit?: string | null;
  /** Files the task cites in its source references; changing these is in scope. */
  readonly citedFiles?: readonly string[];
  /** Files earlier tasks of the same spec changed in scope; building on them is in scope. */
  readonly earlierFiles?: readonly string[];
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
  /** `warn` (default) records out-of-scope files; `strict` refuses them. */
  readonly scopeMode?: 'warn' | 'strict';
  /** Run the fail-before proof when a start commit is known. Default true. */
  readonly proof?: boolean;
  /**
   * The command that runs only some test files, with `{files}` where they go. Defaults to
   * `<command> -- {files}` for `npm test`/`npm run test`, else `<command> {files}`.
   */
  readonly fileCommand?: string;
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

/** A file name that looks like a test, by the conventions of the common runners. */
export function isTestPath(path: string): boolean {
  return (
    /(^|\/)(test|tests|__tests__|spec)\//.test(path) ||
    /\.(test|spec)\.[A-Za-z0-9]+$/.test(path) ||
    /(^|\/)test_[^/]+\.py$/.test(path)
  );
}

/** Quotes one argument for a POSIX shell. Paths come from the agent, so never trust them. */
function shellQuote(value: string): string {
  return `'${value.split("'").join(`'\\''`)}'`;
}

/** The default way to run only some test files, derived from the suite command. */
export function defaultFileCommand(command: string): string {
  const trimmed = command.trim();
  if (trimmed.includes('{files}')) return trimmed;
  return /^(npm|pnpm|yarn)\s+(run\s+)?test\b/.test(trimmed) && !/\s--(\s|$)/.test(trimmed)
    ? `${trimmed} -- {files}`
    : `${trimmed} {files}`;
}

function isCommit(repoDir: string, ref: string): boolean {
  return (
    spawnSync('git', ['cat-file', '-e', `${ref}^{commit}`], { cwd: repoDir, stdio: 'ignore' })
      .status === 0
  );
}

function isAncestor(repoDir: string, ancestor: string, descendant: string): boolean {
  return (
    spawnSync('git', ['merge-base', '--is-ancestor', ancestor, descendant], {
      cwd: repoDir,
      stdio: 'ignore',
    }).status === 0
  );
}

export interface ScopeInput {
  readonly start: string;
  readonly head: string;
  readonly tests: readonly TestRef[];
  readonly cited: readonly string[];
  readonly earlier: readonly string[];
  readonly ignore: readonly string[];
  readonly mode: 'warn' | 'strict';
}

/**
 * Every file changed between the task's start and the gate commit, each marked in or out.
 *
 * In scope: a test file named for a criterion, a file the task cites, a file an earlier
 * task of the same spec changed, and any new file. Out of scope: an existing file the task
 * never mentioned. Always blocking, whatever the mode: an existing test file deleted or
 * renamed away, because removing a test is the cheapest way to make a suite pass.
 */
export function buildScopeReport(repoDir: string, input: ScopeInput): ScopeReport {
  const raw = git(repoDir, ['diff', '--name-status', '-z', '-M', input.start, input.head]);
  const parts = raw.split('\0').filter((p) => p.length > 0);
  const named = new Set(input.tests.map((t) => testFileOf(t.testRef)));
  const cited = new Set(input.cited);
  const earlier = new Set(input.earlier);
  const files: ScopeFile[] = [];
  let alwaysBlocked = false;

  const ignored = (path: string): boolean =>
    input.ignore.some(
      (prefix) => path === prefix || path.startsWith(prefix.endsWith('/') ? prefix : `${prefix}/`),
    );

  for (let i = 0; i < parts.length; i += 1) {
    const status = parts[i] ?? '';
    const letter = status.charAt(0);
    let path = parts[i + 1] ?? '';
    let from: string | null = null;
    i += 1;
    if (letter === 'R' || letter === 'C') {
      from = path;
      path = parts[i + 1] ?? '';
      i += 1;
    }
    if (path.length === 0 || ignored(path)) continue;

    const change: ScopeFile['change'] =
      letter === 'A' || letter === 'C'
        ? 'added'
        : letter === 'D'
          ? 'deleted'
          : letter === 'R'
            ? 'renamed'
            : 'modified';

    const removedTest =
      (change === 'deleted' && isTestPath(path)) ||
      (change === 'renamed' && from !== null && isTestPath(from) && !isTestPath(path));

    let inScope: boolean;
    let reason: string;
    if (removedTest) {
      inScope = false;
      reason = 'an existing test was removed; that is refused in every mode';
      alwaysBlocked = true;
    } else if (named.has(path)) {
      inScope = true;
      reason = 'named as the test for a criterion';
    } else if (cited.has(path) || (from !== null && cited.has(from))) {
      inScope = true;
      reason = 'cited by the task';
    } else if (earlier.has(path) || (from !== null && earlier.has(from))) {
      inScope = true;
      reason = 'changed by an earlier task of this spec';
    } else if (change === 'added') {
      inScope = true;
      reason = 'new file';
    } else {
      inScope = false;
      reason = 'existing file the task does not cite';
    }

    files.push({ path, change, in_scope: inScope, reason });
  }

  const outOfScope = files.some((f) => !f.in_scope);
  return {
    start_commit: input.start,
    files,
    blocked: alwaysBlocked || (input.mode === 'strict' && outOfScope),
    mode: input.mode,
  };
}

/**
 * Credential shapes, each specific enough that a match is almost never innocent.
 *
 * Deliberately no generic "password = ..." rule: test fixtures are full of those, and a
 * check that cries wolf on every task gets switched off. These are the vendor formats and
 * key blocks that a real leak looks like.
 */
const SECRET_PATTERNS: readonly { kind: string; pattern: RegExp }[] = [
  {
    kind: 'private key',
    pattern: /-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP |ENCRYPTED )?PRIVATE KEY-----/,
  },
  { kind: 'AWS access key id', pattern: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/ },
  { kind: 'GitHub token', pattern: /\bgh[pousr]_[A-Za-z0-9]{36,}\b/ },
  { kind: 'GitHub fine-grained token', pattern: /\bgithub_pat_[A-Za-z0-9_]{50,}\b/ },
  { kind: 'Anthropic API key', pattern: /\bsk-ant-[A-Za-z0-9_-]{20,}/ },
  { kind: 'OpenAI API key', pattern: /\bsk-(?:proj-)?[A-Za-z0-9]{32,}\b/ },
  { kind: 'Stripe live key', pattern: /\b(?:sk|rk)_live_[0-9A-Za-z]{20,}\b/ },
  { kind: 'Slack token', pattern: /\bxox[abprs]-[A-Za-z0-9-]{10,}\b/ },
  { kind: 'Google API key', pattern: /\bAIza[0-9A-Za-z_-]{35}\b/ },
  { kind: 'Razorpay live key', pattern: /\brzp_live_[0-9A-Za-z]{14,}\b/ },
];

/** Matches one line against the patterns; the first that fits names the finding. */
export function findSecret(line: string): { kind: string; match: string } | null {
  for (const { kind, pattern } of SECRET_PATTERNS) {
    const found = pattern.exec(line);
    if (found !== null) return { kind, match: found[0] };
  }
  return null;
}

/**
 * Scans the lines added between the task's start and the gate commit.
 *
 * Reads `git diff -U0` so only added lines are seen, with their new line numbers. The
 * value is never kept: a finding carries the path, line, kind and the first four
 * characters, which is enough to find it and not enough to use it.
 */
export function scanAddedSecrets(
  repoDir: string,
  start: string,
  head: string,
  ignore: readonly string[],
): SecretFinding[] {
  const diff = git(repoDir, ['diff', '-U0', '--no-color', '--no-ext-diff', start, head]);
  const findings: SecretFinding[] = [];
  const ignored = (path: string): boolean =>
    ignore.some((p) => path === p || path.startsWith(p.endsWith('/') ? p : `${p}/`));
  let path: string | null = null;
  let line = 0;

  for (const text of diff.split('\n')) {
    if (text.startsWith('+++ ')) {
      const target = text.slice(4);
      const file = target === '/dev/null' ? null : target.replace(/^b\//, '');
      path = file !== null && ignored(file) ? null : file;
      continue;
    }
    const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(text);
    if (hunk !== null) {
      line = Number(hunk[1]);
      continue;
    }
    if (path === null || !text.startsWith('+')) continue;
    const found = findSecret(text.slice(1));
    if (found !== null) {
      findings.push({ path, line, kind: found.kind, preview: `${found.match.slice(0, 4)}…` });
    }
    line += 1;
  }

  return findings;
}

interface ProofInput {
  readonly start: string;
  readonly head: string;
  readonly tests: readonly TestRef[];
  readonly fileCommand: string;
  readonly timeoutMs: number;
}

export interface CommandResult {
  readonly exitCode: number | null;
  readonly output: string;
}

function runShell(command: string, cwd: string, timeoutMs: number, commit: string): CommandResult {
  const result = spawnSync(command, {
    cwd,
    shell: true,
    encoding: 'utf8',
    timeout: timeoutMs,
    maxBuffer: 64 * 1024 * 1024,
    env: { ...process.env, CI: '1', SDD_GATE_COMMIT: commit },
  });
  const output = [result.stdout, result.stderr].filter((s) => s.length > 0).join('\n');
  const killed = result.error !== undefined || result.signal !== null;
  const note =
    result.error !== undefined
      ? `\n[test gate] the command did not complete: ${result.error.message}`
      : result.signal !== null
        ? `\n[test gate] the command was killed by ${result.signal}`
        : '';
  return { exitCode: killed ? null : result.status, output: `${output}${note}` };
}

/** Runs only the named test files at the current checkout, through the file command. */
export function runNamedTests(
  repoDir: string,
  tests: readonly TestRef[],
  fileCommand: string,
  timeoutMs: number,
  commit: string,
): CommandResult & { readonly command: string } {
  const files = [...new Set(tests.map((t) => testFileOf(t.testRef)))];
  const command = fileCommand.split('{files}').join(files.map(shellQuote).join(' '));
  const result = runShell(command, repoDir, timeoutMs, commit);
  return { ...result, output: tail(result.output), command };
}

/**
 * Fail-before, pass-after, for the named test files only.
 *
 * The start commit is checked out into a throwaway git worktree, so the developer's own
 * working tree is never touched. The named test files are copied in from the gate commit
 * (they are usually new), the repository's `node_modules` is linked in when it exists, and
 * the file command runs there. It must fail. The same command then runs at the gate commit,
 * in the repository itself, and must pass — so "failed before" cannot be a broken command.
 *
 * Limit, stated plainly: linking `node_modules` means a workspace package imported by name
 * resolves to the developer's checkout, not the start commit. In a monorepo a test that
 * imports a sibling package by name can therefore pass "before" and be refused. Set
 * `SDD_PROOF=off` for such a repository.
 */
export function runFailBeforeProof(repoDir: string, input: ProofInput): TestProof {
  const files = [...new Set(input.tests.map((t) => testFileOf(t.testRef)))];
  const command = input.fileCommand.split('{files}').join(files.map(shellQuote).join(' '));
  const scratch = mkdtempSync(join(tmpdir(), 'agentforge-proof-'));
  const worktree = join(scratch, 'before');

  let before: CommandResult;
  try {
    git(repoDir, ['worktree', 'add', '--detach', '--quiet', worktree, input.start]);
    for (const file of files) {
      const contents = execFileSync('git', ['show', `${input.head}:${file}`], {
        cwd: repoDir,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      const target = join(worktree, file);
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, contents);
    }
    const modules = join(repoDir, 'node_modules');
    if (existsSync(modules) && !existsSync(join(worktree, 'node_modules'))) {
      symlinkSync(modules, join(worktree, 'node_modules'), 'dir');
    }
    before = runShell(command, worktree, input.timeoutMs, input.start);
  } finally {
    spawnSync('git', ['worktree', 'remove', '--force', worktree], {
      cwd: repoDir,
      stdio: 'ignore',
    });
    rmSync(scratch, { recursive: true, force: true });
    spawnSync('git', ['worktree', 'prune'], { cwd: repoDir, stdio: 'ignore' });
  }

  const after = runShell(command, repoDir, input.timeoutMs, input.head);

  let reason: string | null = null;
  if (before.exitCode === null) reason = 'the named tests did not finish at the start commit';
  else if (before.exitCode === 126 || before.exitCode === 127) {
    reason = `the test command could not run at the start commit (exit ${String(before.exitCode)})`;
  } else if (before.exitCode === 0) {
    reason = 'the named tests already passed before the change, so they do not test it';
  } else if (after.exitCode !== 0) {
    reason = `the named tests did not pass on their own at the gate commit (exit ${String(after.exitCode)}); check SDD_TEST_FILE_COMMAND`;
  }

  return {
    start_commit: input.start,
    command,
    exit_code: before.exitCode,
    after_exit_code: after.exitCode,
    failed_before: reason === null,
    reason,
    output_tail: tail(
      `--- at start commit ${input.start.slice(0, 12)} ---\n${before.output}\n--- at gate commit ${input.head.slice(0, 12)} ---\n${after.output}`,
    ),
  };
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

      // Checked before the suite runs: a start commit that is gone, or no longer under HEAD,
      // means the history under the task was rewritten, and nothing after it can be bound.
      const start = request.startCommit ?? null;
      if (start !== null) {
        if (!isCommit(repoDir, start)) {
          throw new ValidationError(
            `the commit this task was claimed at, ${start.slice(0, 12)}, is not in this repository`,
            { start_commit: start },
          );
        }
        if (!isAncestor(repoDir, start, head)) {
          throw new ValidationError(
            `the commit this task was claimed at, ${start.slice(0, 12)}, is not an ancestor of ` +
              `HEAD ${head.slice(0, 12)}: history under the task was rewritten. Release the ` +
              'task and claim it again from the current HEAD.',
            { start_commit: start, head },
          );
        }
      }

      const started = Date.now();
      const suite = runShell(command, repoDir, timeoutMs, head);
      const durationMs = Date.now() - started;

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

      const passed = suite.exitCode === 0;
      const scope =
        start === null
          ? null
          : buildScopeReport(repoDir, {
              start,
              head,
              tests: request.tests,
              cited: request.citedFiles ?? [],
              earlier: request.earlierFiles ?? [],
              ignore,
              mode: options.scopeMode ?? 'warn',
            });
      const secrets = start === null ? null : scanAddedSecrets(repoDir, start, head, ignore);
      const proof =
        start === null || !passed || options.proof === false
          ? null
          : runFailBeforeProof(repoDir, {
              start,
              head,
              tests: request.tests,
              fileCommand: options.fileCommand ?? defaultFileCommand(command),
              timeoutMs,
            });

      return {
        commit: head,
        command,
        exitCode: suite.exitCode,
        passed,
        outputTail: tail(suite.output),
        durationMs,
        scope,
        proof,
        secrets,
      };
    },
  };
}
