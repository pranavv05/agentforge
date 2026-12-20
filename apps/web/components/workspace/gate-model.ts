import type {
  GateRunView,
  GetSpecGateResponse,
  ScopeReport,
  SecretFinding,
  TaskStatus,
  TestProof,
} from '@agentforge/contract';

/**
 * What the gate decided, phrased for the person reading it.
 *
 * Pure functions over the `GET /api/specs/:id/gate` payload, kept out of the components
 * so every sentence the gate screen can say is unit-tested against the record that
 * produced it. The screen never infers a verdict the record does not hold: a check that
 * was not run is `none` and reads "not checked", never green by omission.
 *
 * Verdicts map one-to-one onto the four colours the workspace allows for state. Each is
 * always paired with a glyph and a word, so nothing here depends on seeing colour.
 */

export type Verdict = 'pass' | 'fail' | 'warn' | 'none';

export type GateTask = GetSpecGateResponse['tasks'][number];
export type GateStage = GetSpecGateResponse['stages'][number];

export interface Check {
  readonly key: 'tests' | 'proof' | 'scope' | 'secrets';
  /** The row's name, which never changes between runs so rows line up when compared. */
  readonly label: string;
  readonly verdict: Verdict;
  /** One sentence: what the code found. */
  readonly headline: string;
  /** The evidence behind it, in the record's own terms (command, exit code, commit). */
  readonly evidence: readonly string[];
}

/** The twelve characters a commit or hash is shown by everywhere in the workspace. */
export function short(sha: string): string {
  return sha.slice(0, 12);
}

/** `850 ms`, `4.2 s`, `2 min 05 s`. Deterministic, so server and client render alike. */
export function formatDuration(ms: number): string {
  if (ms < 1000) return `${String(Math.round(ms))} ms`;
  const seconds = ms / 1000;
  if (seconds < 60) return `${seconds.toFixed(1)} s`;
  const whole = Math.round(seconds);
  const minutes = Math.floor(whole / 60);
  const rest = whole % 60;
  return `${String(minutes)} min ${String(rest).padStart(2, '0')} s`;
}

/**
 * `2026-12-20 14:03 UTC`.
 *
 * Not `toLocaleString`: the server and the browser can sit in different time zones, and a
 * timestamp that renders differently on each is a hydration mismatch. UTC is also what
 * the audit log records, so the two can be compared by eye.
 */
export function formatTimestamp(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  const pad = (value: number): string => String(value).padStart(2, '0');
  return (
    `${String(date.getUTCFullYear())}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())} ` +
    `${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())} UTC`
  );
}

function exitPhrase(code: number | null): string {
  return code === null ? 'stopped before exit' : `exit ${String(code)}`;
}

export function testsCheck(run: GateRunView): Check {
  const evidence = [run.command, exitPhrase(run.exit_code), formatDuration(run.duration_ms)];

  if (run.passed) {
    return {
      key: 'tests',
      label: 'Tests at the commit',
      verdict: 'pass',
      headline: `Tests passed at ${short(run.commit_sha)}`,
      evidence,
    };
  }

  return {
    key: 'tests',
    label: 'Tests at the commit',
    verdict: 'fail',
    headline:
      run.exit_code === null
        ? `Tests were stopped before finishing at ${short(run.commit_sha)}`
        : `Tests failed at ${short(run.commit_sha)}`,
    evidence,
  };
}

export function proofCheck(proof: TestProof | null): Check {
  const label = 'Fail-before proof';

  if (proof === null) {
    return {
      key: 'proof',
      label,
      verdict: 'none',
      headline: 'Not checked: the named tests were not run against the starting commit',
      evidence: [],
    };
  }

  const evidence = [
    `before at ${short(proof.start_commit)}: ${exitPhrase(proof.exit_code)}`,
    `after: ${exitPhrase(proof.after_exit_code)}`,
    proof.command,
  ];

  return proof.failed_before
    ? {
        key: 'proof',
        label,
        verdict: 'pass',
        headline: 'The named tests failed before the change and pass after it, so they test it',
        evidence,
      }
    : {
        key: 'proof',
        label,
        verdict: 'fail',
        headline:
          proof.reason === null
            ? 'The named tests did not fail before the change, so they prove nothing'
            : `Not proven: ${proof.reason}`,
        evidence,
      };
}

export function outOfScope(scope: ScopeReport): readonly ScopeReport['files'][number][] {
  return scope.files.filter((file) => !file.in_scope);
}

export function scopeCheck(scope: ScopeReport | null): Check {
  const label = 'Scope';

  if (scope === null) {
    return {
      key: 'scope',
      label,
      verdict: 'none',
      headline: 'Not checked: no diff was compared against the task',
      evidence: [],
    };
  }

  const evidence = [`${short(scope.start_commit)} → this commit`, `${scope.mode} mode`];
  const outside = outOfScope(scope).length;
  const files = (n: number): string => `${String(n)} file${n === 1 ? '' : 's'}`;

  if (scope.blocked) {
    return {
      key: 'scope',
      label,
      verdict: 'fail',
      headline: `${files(outside)} outside the task's scope, so the completion was refused`,
      evidence,
    };
  }

  if (outside > 0) {
    return {
      key: 'scope',
      label,
      verdict: 'warn',
      headline: `${files(outside)} outside the task's scope, recorded but not refused`,
      evidence,
    };
  }

  if (scope.files.length === 0) {
    return {
      key: 'scope',
      label,
      verdict: 'warn',
      headline: 'No files changed between the starting commit and this one',
      evidence,
    };
  }

  return {
    key: 'scope',
    label,
    verdict: 'pass',
    headline: `All ${files(scope.files.length)} changed stayed inside the task's scope`,
    evidence,
  };
}

export function secretsCheck(secrets: readonly SecretFinding[] | null): Check {
  const label = 'Secrets';
  if (secrets === null) {
    return {
      key: 'secrets',
      label,
      verdict: 'none',
      headline: 'Not checked: no starting commit to scan from',
      evidence: [],
    };
  }
  if (secrets.length === 0) {
    return {
      key: 'secrets',
      label,
      verdict: 'pass',
      headline: 'Nothing in the added lines looks like a credential',
      evidence: [],
    };
  }
  return {
    key: 'secrets',
    label,
    verdict: 'fail',
    headline: `${String(secrets.length)} added line${secrets.length === 1 ? '' : 's'} look${
      secrets.length === 1 ? 's' : ''
    } like a credential, so the completion was refused`,
    // Where and what kind, with four characters at most: never the value.
    evidence: secrets.map((f) => `${f.path}:${String(f.line)} ${f.kind} (${f.preview})`),
  };
}

export function runChecks(run: GateRunView): readonly Check[] {
  return [testsCheck(run), proofCheck(run.proof), scopeCheck(run.scope), secretsCheck(run.secrets)];
}

/**
 * One word for a whole run: red if any check is red, amber if any is amber, green when
 * the tests passed and nothing objected. An unchecked row does not turn a run green or
 * red; it is shown as unchecked inside it.
 */
export function runVerdict(run: GateRunView): Verdict {
  const verdicts = runChecks(run).map((check) => check.verdict);
  if (verdicts.includes('fail')) return 'fail';
  if (verdicts.includes('warn')) return 'warn';
  return 'pass';
}

/**
 * Newest first. The server returns runs oldest first in the order they were recorded, so a
 * tie on the timestamp is broken by that position, not by id: ids are not ordered, and
 * two runs in the same millisecond must not swap between polls.
 */
export function newestFirst(runs: readonly GateRunView[]): readonly GateRunView[] {
  return runs
    .map((run, index) => ({ run, index }))
    .sort((a, b) =>
      a.run.created_at === b.run.created_at
        ? b.index - a.index
        : b.run.created_at.localeCompare(a.run.created_at),
    )
    .map((entry) => entry.run);
}

const TASK_LABEL: Readonly<Record<TaskStatus, string>> = {
  pending: 'Not started',
  in_progress: 'In progress',
  completed: 'Verified',
  blocked: 'Blocked',
};

const TASK_VERDICT: Readonly<Record<TaskStatus, Verdict>> = {
  pending: 'none',
  in_progress: 'warn',
  completed: 'pass',
  blocked: 'fail',
};

export function taskLabel(status: TaskStatus): string {
  return TASK_LABEL[status];
}

export function taskVerdict(status: TaskStatus): Verdict {
  return TASK_VERDICT[status];
}

export interface GateSummary {
  readonly tasks: number;
  readonly verified: number;
  readonly runs: number;
  /** Runs where at least one check was red. */
  readonly failed: number;
}

export function summarise(tasks: readonly GateTask[]): GateSummary {
  const runs = tasks.flatMap((task) => task.runs);
  return {
    tasks: tasks.length,
    verified: tasks.filter((task) => task.status === 'completed').length,
    runs: runs.length,
    failed: runs.filter((run) => runVerdict(run) === 'fail').length,
  };
}

/** The word a screen reader hears for a verdict, since the glyph is decorative. */
export function verdictWord(verdict: Verdict): string {
  switch (verdict) {
    case 'pass':
      return 'passed';
    case 'fail':
      return 'failed';
    case 'warn':
      return 'warning';
    case 'none':
      return 'not checked';
  }
}

/** The criterion id a test reference proves, with the file and test name split apart. */
export function splitTestRef(ref: string): { readonly file: string; readonly name: string | null } {
  const at = ref.indexOf(' > ');
  if (at === -1) return { file: ref, name: null };
  return { file: ref.slice(0, at), name: ref.slice(at + 3) };
}
