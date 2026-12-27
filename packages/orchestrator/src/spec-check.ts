import { spawnSync, execFileSync } from 'node:child_process';
import {
  SPEC_LOCK_KEY_FILE,
  type SpecCheckItem,
  type SpecCheckReport,
  type SpecLock,
  specLockFile,
} from '@agentforge/contract';
import { createPublicKey } from 'node:crypto';
import { matchesAny } from './globs.ts';
import { keyIdOf, verifySpecLock } from './spec-lock-sign.ts';
import {
  DEFAULT_TEST_TIMEOUT_MS,
  type TestRef,
  buildScopeReport,
  runFailBeforeProof,
  runNamedTests,
  scanAddedSecrets,
  testFileOf,
} from './test-gate.ts';

/**
 * The spec check: a pull request, judged against the approved spec it implements.
 *
 * Runs in the governed repository's CI, with no AgentForge server and no database: the
 * signed lock committed under `.agentforge/` is the only input besides git. Every rival
 * we compared checks code against a spec inside an editor or a chat session; this is a
 * check that can block the merge, whatever agent or person wrote the code.
 *
 * It fails a PR that:
 * - is not linked to an approved spec, or whose lock does not verify (edited after export,
 *   signed by another key, or a key swapped in the same PR);
 * - changes an existing file no task cites, or deletes an existing test;
 * - leaves an acceptance criterion with no test the gate saw pass, or names a test file
 *   that is not in the PR's head;
 * - fails the named tests, when a test command is given (and, with `proof`, when those
 *   tests already passed at the PR's base, so they do not test the change);
 * - adds a credential-shaped string.
 */

export interface SpecCheckOptions {
  readonly repoDir: string;
  /** The branch the PR merges into, e.g. `origin/main`. The diff starts at the merge base. */
  readonly base: string;
  readonly head?: string;
  /** Overrides the spec found from trailers or locks. */
  readonly specId?: string;
  /** `strict` (default) fails on an out-of-scope file; `warn` reports it. */
  readonly scopeMode?: 'strict' | 'warn';
  /** Report a criterion with no gate-passed test as a warning, for a PR that is part one. */
  readonly allowPartial?: boolean;
  /** The command that runs some test files, with `{files}`. Unset skips running tests. */
  readonly fileCommand?: string | null;
  /**
   * The key id the repository trusts, pinned outside the PR (a repository variable).
   * Set, it replaces trust-on-first-use: the committed key must be this one, and a
   * rotation to it is accepted.
   */
  readonly trustedKeyId?: string | null;
  /** Also require the named tests to fail at the merge base. */
  readonly proof?: boolean;
  /**
   * The fewest different approvers the repository accepts per artifact, pinned outside
   * the PR. A lock exported from a one-approver server then fails here, so a team can
   * insist on two-person review even if someone runs a laxer AgentForge.
   */
  readonly minApprovals?: number;
  readonly timeoutMs?: number;
}

const LOCK_PATTERN = /^\.agentforge\/specs\/([A-Za-z0-9_-]+)\.lock\.json$/;
const TRAILER = /^AgentForge-Spec:\s*([A-Za-z0-9_-]+)\s*$/gim;
const SHOWN = 8;

const plural = (n: number, one: string, many: string): string =>
  `${String(n)} ${n === 1 ? one : many}`;

function git(repoDir: string, args: readonly string[]): string {
  return execFileSync('git', args, {
    cwd: repoDir,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

function showAt(repoDir: string, commit: string, path: string): string | null {
  const result = spawnSync('git', ['show', `${commit}:${path}`], {
    cwd: repoDir,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
  return result.status === 0 ? result.stdout : null;
}

function changedPaths(repoDir: string, base: string, head: string): string[] {
  return git(repoDir, ['diff', '--name-only', '-z', '--no-renames', base, head])
    .split('\0')
    .filter((p) => p.length > 0);
}

function lockIdsAt(repoDir: string, commit: string): string[] {
  return git(repoDir, ['ls-tree', '-r', '--name-only', '-z', commit, '.agentforge/specs/'])
    .split('\0')
    .map((p) => LOCK_PATTERN.exec(p)?.[1])
    .filter((id): id is string => id !== undefined);
}

/** Which spec this PR implements, and how that was decided. */
function linkSpec(
  options: SpecCheckOptions,
  repoDir: string,
  base: string,
  head: string,
  changed: readonly string[],
): { specId: string; how: string } | { error: string } {
  if (options.specId !== undefined && options.specId.trim() !== '') {
    return { specId: options.specId.trim(), how: 'named by the check configuration' };
  }
  const messages = git(repoDir, ['log', '--format=%B%x00', `${base}..${head}`]);
  const trailers = new Set([...messages.matchAll(TRAILER)].map((m) => m[1] ?? ''));
  if (trailers.size > 1) {
    return { error: `the commits name more than one spec: ${[...trailers].join(', ')}` };
  }
  const [trailer] = [...trailers];
  if (trailer !== undefined) return { specId: trailer, how: 'named by an AgentForge-Spec trailer' };

  const changedLocks = changed
    .map((p) => LOCK_PATTERN.exec(p)?.[1])
    .filter((id): id is string => id !== undefined);
  if (changedLocks.length === 1 && changedLocks[0] !== undefined) {
    return { specId: changedLocks[0], how: 'its lock is committed in this PR' };
  }
  const all = lockIdsAt(repoDir, head);
  if (all.length === 1 && all[0] !== undefined) {
    return { specId: all[0], how: 'the only spec locked in this repository' };
  }
  return {
    error:
      all.length === 0
        ? 'no spec lock is committed. Export the approved spec with `npm run spec:lock` and commit it'
        : `${String(all.length)} specs are locked and none is named. Add a commit trailer ` +
          '`AgentForge-Spec: <spec id>`',
  };
}

const skipped = (id: SpecCheckItem['id'], title: string, why: string): SpecCheckItem => ({
  id,
  title,
  status: 'skip',
  detail: why,
});

export function checkPullRequest(options: SpecCheckOptions): SpecCheckReport {
  const repoDir = git(options.repoDir, ['rev-parse', '--show-toplevel']).trim();
  const head = git(repoDir, ['rev-parse', '--verify', `${options.head ?? 'HEAD'}^{commit}`]).trim();
  const tip = git(repoDir, ['rev-parse', '--verify', `${options.base}^{commit}`]).trim();
  const base = git(repoDir, ['merge-base', tip, head]).trim();
  const changed = changedPaths(repoDir, base, head);
  const checks: SpecCheckItem[] = [];
  const finish = (lock: SpecLock | null): SpecCheckReport => ({
    spec_id: lock?.spec.id ?? null,
    spec_title: lock?.spec.title ?? null,
    base,
    head,
    passed: checks.every((c) => c.status !== 'fail'),
    checks,
  });
  const skipRest = (why: string): void => {
    const rest: [SpecCheckItem['id'], string][] = [
      ['key', 'Signing key'],
      ['signature', 'Lock signature'],
      ['approvals', 'Approvals'],
      ['scope', 'Scope'],
      ['tests-mapped', 'Every criterion has a test'],
      ['tests-pass', 'Named tests pass'],
    ];
    for (const [id, title] of rest) {
      if (!checks.some((c) => c.id === id)) checks.push(skipped(id, title, why));
    }
  };

  // Secrets are checked whatever else happens: a leaked key is a leak with or without a spec.
  const secretItem = (): SpecCheckItem => {
    const found = scanAddedSecrets(repoDir, base, head, ['.agentforge']);
    return found.length === 0
      ? {
          id: 'secrets',
          title: 'No secrets added',
          status: 'pass',
          detail: 'no credential-shaped strings in added lines',
        }
      : {
          id: 'secrets',
          title: 'No secrets added',
          status: 'fail',
          detail: `${String(found.length)} credential-shaped string(s) in added lines`,
          items: found
            .slice(0, SHOWN)
            .map((f) => `${f.path}:${String(f.line)} ${f.kind} (${f.preview})`),
        };
  };

  // A PR that edits the workflow running this check can switch it off from inside, since
  // pull_request runs the PR's own copy. Not a failure (workflows change legitimately), but
  // never silent.
  const workflowItem = (): SpecCheckItem => {
    const edited = changed.filter((p) => {
      if (!/^\.github\/workflows\/[^/]+\.ya?ml$/.test(p)) return false;
      const before = showAt(repoDir, base, p) ?? '';
      const after = showAt(repoDir, head, p) ?? '';
      return /agentforge|spec[:-]check/i.test(`${before}\n${after}`);
    });
    return edited.length === 0
      ? {
          id: 'workflow',
          title: 'Check workflow untouched',
          status: 'pass',
          detail: 'no workflow that runs the spec check is edited',
        }
      : {
          id: 'workflow',
          title: 'Check workflow untouched',
          status: 'warn',
          detail:
            'this PR edits the workflow that runs the spec check, which could switch it off. ' +
            'Review it, and make the check a required status',
          items: edited,
        };
  };

  // 1. Which spec.
  const link = linkSpec(options, repoDir, base, head, changed);
  if ('error' in link) {
    checks.push({
      id: 'linked',
      title: 'Linked to an approved spec',
      status: 'fail',
      detail: link.error,
    });
    skipRest('not checked: no spec is linked');
    checks.push(workflowItem(), secretItem());
    return finish(null);
  }
  const lockPath = specLockFile(link.specId);
  const rawLock = showAt(repoDir, head, lockPath);
  if (rawLock === null) {
    checks.push({
      id: 'linked',
      title: 'Linked to an approved spec',
      status: 'fail',
      detail: `spec ${link.specId} (${link.how}) has no lock at ${lockPath}`,
    });
    skipRest('not checked: the spec has no lock');
    checks.push(workflowItem(), secretItem());
    return finish(null);
  }
  checks.push({
    id: 'linked',
    title: 'Linked to an approved spec',
    status: 'pass',
    detail: `spec ${link.specId}, ${link.how}`,
  });

  // 2. The key: committed, and not swapped by the PR it is meant to judge.
  const key = showAt(repoDir, head, SPEC_LOCK_KEY_FILE);
  const keyAtBase = showAt(repoDir, base, SPEC_LOCK_KEY_FILE);
  if (key === null) {
    checks.push({
      id: 'key',
      title: 'Signing key',
      status: 'fail',
      detail: `${SPEC_LOCK_KEY_FILE} is not committed`,
    });
    skipRest('not checked: no public key to verify the lock with');
    checks.push(workflowItem(), secretItem());
    return finish(null);
  }
  let committedKeyId: string | null = null;
  try {
    committedKeyId = keyIdOf(createPublicKey(key));
  } catch {
    committedKeyId = null;
  }
  const pinned = (options.trustedKeyId ?? '').trim().toLowerCase();
  if (pinned !== '') {
    if (committedKeyId !== pinned) {
      checks.push({
        id: 'key',
        title: 'Signing key',
        status: 'fail',
        detail: `the committed key is ${committedKeyId ?? 'unreadable'}, but this repository trusts ${pinned}`,
      });
      skipRest('not checked: the key is not the one this repository trusts');
      checks.push(workflowItem(), secretItem());
      return finish(null);
    }
    checks.push({
      id: 'key',
      title: 'Signing key',
      status: 'pass',
      detail: `${pinned}, the key this repository pins`,
    });
  } else if (keyAtBase !== null && keyAtBase !== key) {
    checks.push({
      id: 'key',
      title: 'Signing key',
      status: 'fail',
      detail:
        'this PR replaces the signing key, so it could sign its own lock. Change the key in a ' +
        'PR of its own, or pin the new key id as the trusted key',
    });
    skipRest('not checked: the key is not trusted');
    checks.push(workflowItem(), secretItem());
    return finish(null);
  } else if (keyAtBase === null) {
    checks.push({
      id: 'key',
      title: 'Signing key',
      status: 'warn',
      detail:
        `first lock in this repository, so key ${committedKeyId ?? '?'} is trusted on first use. ` +
        'Pin it: set the trusted-key input to that id from a repository variable',
    });
  } else {
    checks.push({
      id: 'key',
      title: 'Signing key',
      status: 'pass',
      detail: 'unchanged from the base branch',
    });
  }

  // 3. Signature and approval hashes.
  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(rawLock);
  } catch {
    parsedJson = null;
  }
  const verdict = verifySpecLock(parsedJson, key);
  if (!verdict.ok) {
    checks.push({
      id: 'signature',
      title: 'Lock signature',
      status: 'fail',
      detail: verdict.reason,
    });
    skipRest('not checked: the lock did not verify, so its contents cannot be trusted');
    checks.push(workflowItem(), secretItem());
    return finish(null);
  }
  const lock = verdict.lock;
  checks.push({
    id: 'signature',
    title: 'Lock signature',
    status: 'pass',
    detail: `signed by key ${lock.key_id}`,
  });
  const lockRequired = lock.required_approvals ?? 1;
  const needed = Math.max(lockRequired, options.minApprovals ?? 1);
  const short = (['requirements', 'design', 'tasks'] as const).filter(
    (kind) =>
      new Set(lock.approvals.filter((a) => a.kind === kind).map((a) => a.actor)).size < needed,
  );
  checks.push({
    id: 'approvals',
    title: 'Approvals',
    status: short.length === 0 ? 'pass' : 'fail',
    detail:
      short.length === 0
        ? needed === 1
          ? 'requirements, design and tasks each approved at the content in the lock'
          : `requirements, design and tasks each approved by ${String(needed)} different people`
        : `${short.join(', ')} approved by fewer than ${String(needed)} different people` +
          (needed > lockRequired ? ' (this repository requires more than the lock recorded)' : ''),
    items: lock.approvals.map(
      (a) =>
        `${a.kind} v${String(lock.artifacts[a.kind].version)}: ${a.actor}, ${a.approved_at.slice(0, 10)}`,
    ),
  });

  // 4. Scope.
  const tests: TestRef[] = lock.tests.map((t) => ({
    criterionId: t.criterion_id,
    testRef: t.test_ref,
  }));
  const cited = [
    ...new Set(lock.artifacts.tasks.content.tasks.flatMap((t) => t.source_refs.map((r) => r.file))),
  ];
  const mode = options.scopeMode ?? 'strict';
  const scope = buildScopeReport(repoDir, {
    start: base,
    head,
    tests,
    cited,
    earlier: [],
    ignore: ['.agentforge'],
    mode: mode === 'strict' ? 'strict' : 'warn',
  });
  // Paths the lock allows beyond the cited files. Never a deleted test: that stays refused.
  const allow = lock.scope.allow;
  const files = scope.files.map((f) => {
    if (f.in_scope || f.reason.startsWith('an existing test was removed')) return f;
    const glob = matchesAny(f.path, allow);
    return glob === null ? f : { ...f, in_scope: true, reason: `allowed by the lock (${glob})` };
  });
  const removedTest = files.some((f) => f.reason.startsWith('an existing test was removed'));
  const outside = files.filter((f) => !f.in_scope);
  const blocked = removedTest || (mode === 'strict' && outside.length > 0);
  checks.push(
    outside.length === 0
      ? {
          id: 'scope',
          title: 'Scope',
          status: 'pass',
          detail: `${plural(files.length, 'file', 'files')} changed, all cited by a task, named as a test, new, or allowed by the lock`,
        }
      : {
          id: 'scope',
          title: 'Scope',
          status: blocked ? 'fail' : 'warn',
          detail: `${String(outside.length)} of ${String(files.length)} changed file(s) are outside the approved tasks`,
          items: outside.slice(0, SHOWN).map((f) => `${f.path}: ${f.reason}`),
        },
  );

  // 5. Every acceptance criterion has a test the gate saw pass, present in this head.
  const criteria = lock.artifacts.requirements.content.requirements.flatMap((r) =>
    r.acceptance_criteria.map((c) => c.id),
  );
  const byCriterion = new Map(lock.tests.map((t) => [t.criterion_id, t]));
  const unmapped = criteria.filter((id) => !byCriterion.has(id));
  const missingFiles = lock.tests.filter(
    (t) => showAt(repoDir, head, testFileOf(t.test_ref)) === null,
  );
  const mappedProblems = [
    ...unmapped.map((id) => `${id}: no test the gate saw pass`),
    ...missingFiles.map(
      (t) => `${t.criterion_id}: ${testFileOf(t.test_ref)} is not in this PR's head`,
    ),
  ];
  checks.push(
    mappedProblems.length === 0
      ? {
          id: 'tests-mapped',
          title: 'Every criterion has a test',
          status: 'pass',
          detail: `${plural(criteria.length, 'criterion', 'criteria')}, each with a test the gate saw fail before and pass after`,
        }
      : {
          id: 'tests-mapped',
          title: 'Every criterion has a test',
          status: missingFiles.length === 0 && options.allowPartial === true ? 'warn' : 'fail',
          detail: `${String(unmapped.length)} of ${String(criteria.length)} criteria have no test; ${String(missingFiles.length)} named test file(s) are missing`,
          items: mappedProblems.slice(0, SHOWN),
        },
  );

  // 6. Run the named tests.
  const fileCommand = options.fileCommand ?? null;
  const runnable = tests.filter((t) => showAt(repoDir, head, testFileOf(t.testRef)) !== null);
  if (fileCommand === null || fileCommand.trim() === '') {
    checks.push(skipped('tests-pass', 'Named tests pass', 'no test command configured'));
  } else if (runnable.length === 0) {
    checks.push(skipped('tests-pass', 'Named tests pass', 'no named test files to run'));
  } else {
    const command = fileCommand.includes('{files}') ? fileCommand : `${fileCommand} {files}`;
    const timeoutMs = options.timeoutMs ?? DEFAULT_TEST_TIMEOUT_MS;
    if (options.proof === true) {
      const proof = runFailBeforeProof(repoDir, {
        start: base,
        head,
        tests: runnable,
        fileCommand: command,
        timeoutMs,
      });
      checks.push({
        id: 'tests-pass',
        title: 'Named tests pass',
        status: proof.failed_before ? 'pass' : 'fail',
        detail: proof.failed_before
          ? `failed at the merge base, pass at the head (${proof.command})`
          : (proof.reason ?? 'the fail-before proof did not hold'),
      });
    } else {
      const run = runNamedTests(repoDir, runnable, command, timeoutMs, head);
      checks.push({
        id: 'tests-pass',
        title: 'Named tests pass',
        status: run.exitCode === 0 ? 'pass' : 'fail',
        detail:
          run.exitCode === 0
            ? `${String(runnable.length)} named test(s) pass at the head (${run.command})`
            : `the named tests exited ${String(run.exitCode)} (${run.command})`,
      });
    }
  }

  checks.push(workflowItem(), secretItem());
  return finish(lock);
}

const ICON: Record<SpecCheckItem['status'], string> = {
  pass: 'pass',
  fail: '**fail**',
  warn: 'warning',
  skip: 'not run',
};

/** The verdict as Markdown, for the job summary and the console. */
export function renderSpecCheck(report: SpecCheckReport): string {
  const lines = [
    `## AgentForge spec check: ${report.passed ? 'passed' : 'failed'}`,
    '',
    report.spec_id === null
      ? 'No approved spec could be verified for this pull request.'
      : `Spec \`${report.spec_id}\`: ${report.spec_title ?? ''}`,
    '',
    `Diff: \`${report.base.slice(0, 12)}..${report.head.slice(0, 12)}\``,
    '',
    '| Check | Result | Detail |',
    '| --- | --- | --- |',
    ...report.checks.map(
      (c) => `| ${c.title} | ${ICON[c.status]} | ${c.detail.split('|').join('\\|')} |`,
    ),
  ];
  for (const c of report.checks) {
    // Passing checks list nothing, except who approved what: that is the record.
    if (c.items === undefined || c.items.length === 0) continue;
    if (c.status === 'pass' && c.id !== 'approvals') continue;
    lines.push('', `**${c.title}**`, '', ...c.items.map((i) => `- ${i}`));
  }
  return `${lines.join('\n')}\n`;
}
