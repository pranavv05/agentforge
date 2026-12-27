import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { TasksProposalSchema, type AgentForgeError } from '@agentforge/contract';
import { schema } from '@agentforge/db';
import {
  checkCiClaims,
  claimCiCompletion,
  getSpec,
  linkGithubRepo,
  listAuditEntries,
  listTasks,
  pendingCiClaims,
  resolveCiClaim,
  startTask,
  syncTasks,
} from '../src/index.ts';
import type { GateRun } from '../src/test-gate.ts';
import {
  AGENT,
  HUMAN,
  driveTo,
  makeSpec,
  makeTestDb,
  samplePayload,
  type TestDb,
} from './helpers.ts';

/**
 * The CI gate: claims recorded by the server, verified by the repository's own runner.
 *
 * The runner half is tested against a real git repository and a real test process, so a
 * green result here means the same gate a local server would run did run.
 */

const REPO = 'acme/billing';
const TEST = { criterionId: 'AC-001', testRef: 'test/gst.test.mjs > rejects a missing GSTIN' };
const EVIDENCE = 'Added the GST validator in src/gst.mjs with a test covering AC-001.';

let t: TestDb;
let repo: string;

beforeEach(() => {
  t = makeTestDb();
  repo = mkdtempSync(join(tmpdir(), 'agentforge-ci-'));
});
afterEach(() => {
  t.cleanup();
  rmSync(repo, { recursive: true, force: true });
});

const git = (...args: string[]) =>
  execFileSync('git', args, {
    cwd: repo,
    encoding: 'utf8',
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 't',
      GIT_AUTHOR_EMAIL: 't@x',
      GIT_COMMITTER_NAME: 't',
      GIT_COMMITTER_EMAIL: 't@x',
    },
  }).trim();
const write = (path: string, body: string) => {
  mkdirSync(dirname(join(repo, path)), { recursive: true });
  writeFileSync(join(repo, path), body);
};
const commit = (message: string) => {
  git('add', '-A');
  git('commit', '-q', '-m', message);
  return git('rev-parse', 'HEAD');
};

function implementing(linked = true): string {
  const spec = makeSpec(t.db);
  driveTo(t.db, spec.id, 'READY_FOR_IMPLEMENTATION');
  syncTasks(t.db, spec.id, TasksProposalSchema.parse(samplePayload('tasks')));
  if (linked) {
    linkGithubRepo(t.db, { specId: spec.id, repo: REPO, actor: HUMAN, correlationId: 'run_test' });
  }
  startTask(t.db, {
    specId: spec.id,
    taskKey: 'TASK-001',
    actor: AGENT,
    expectedVersion: getSpec(t.db, spec.id)!.version,
  });
  return spec.id;
}

const claim = (specId: string, sha: string) =>
  claimCiCompletion(t.db, {
    specId,
    taskKey: 'TASK-001',
    evidence: EVIDENCE,
    commit: sha,
    tests: [TEST],
    actor: AGENT,
  });

const goodRun = (sha: string): GateRun => ({
  commit: sha,
  command: 'node {files}',
  exitCode: 0,
  passed: true,
  outputTail: '',
  durationMs: 10,
  scope: { start_commit: 'b'.repeat(40), files: [], blocked: false, mode: 'strict' },
  proof: {
    start_commit: 'b'.repeat(40),
    command: 'node test/gst.test.mjs',
    exit_code: 1,
    after_exit_code: 0,
    failed_before: true,
    reason: null,
    output_tail: '',
  },
  secrets: [],
});

const code = (fn: () => unknown): string => {
  try {
    fn();
  } catch (error) {
    return (error as AgentForgeError).code;
  }
  return 'NO_ERROR';
};

describe('claims', () => {
  it('records a claim, and nothing runs on the server', () => {
    const id = implementing();
    const row = claim(id, 'a'.repeat(40));
    expect(row.status).toBe('pending');
    expect(listTasks(t.db, id).find((x) => x.task_key === 'TASK-001')?.status).toBe('in_progress');
    expect(t.db.select().from(schema.taskTestRuns).all()).toHaveLength(0);
  });

  it('refuses a claim on a spec no repository can verify', () => {
    const id = implementing(false);
    expect(code(() => claim(id, 'a'.repeat(40)))).toBe('PRECONDITION_FAILED');
  });

  it('applies the same coverage rule as a local completion', () => {
    const id = implementing();
    expect(
      code(() =>
        claimCiCompletion(t.db, {
          specId: id,
          taskKey: 'TASK-001',
          evidence: EVIDENCE,
          commit: 'a'.repeat(40),
          tests: [],
          actor: AGENT,
        }),
      ),
    ).toBe('VALIDATION_FAILED');
  });

  it('keeps one pending claim per task: a newer commit replaces the older', () => {
    const id = implementing();
    claim(id, 'a'.repeat(40));
    claim(id, 'c'.repeat(40));
    expect(pendingCiClaims(t.db, REPO).map((c) => c.commit)).toEqual(['c'.repeat(40)]);
  });

  it('shows claims only to the repository the spec is linked to, ignoring case', () => {
    const id = implementing();
    claim(id, 'a'.repeat(40));
    expect(pendingCiClaims(t.db, 'ACME/Billing')).toHaveLength(1);
    expect(pendingCiClaims(t.db, 'mallory/billing')).toHaveLength(0);
  });

  it('drops pending claims when the spec is linked to another repository', () => {
    const id = implementing();
    claim(id, 'a'.repeat(40));
    linkGithubRepo(t.db, { specId: id, repo: 'acme/other', actor: HUMAN, correlationId: 'run_t' });
    expect(pendingCiClaims(t.db, REPO)).toHaveLength(0);
    expect(pendingCiClaims(t.db, 'acme/other')).toHaveLength(0);
  });

  it('puts linking a spec on the audit record', () => {
    const id = implementing();
    expect(listAuditEntries(t.db, id).some((e) => e.reason?.includes(`linked to ${REPO}`))).toBe(
      true,
    );
  });
});

describe('resolving a claim', () => {
  it('completes the task through the normal completion path', () => {
    const id = implementing();
    const sha = 'a'.repeat(40);
    const row = claim(id, sha);
    const result = resolveCiClaim(t.db, { claimId: row.id, repo: REPO, run: goodRun(sha) });
    expect(result).toEqual({ status: 'passed', reason: null, specCompleted: true });
    expect(getSpec(t.db, id)?.status).toBe('DONE');
    expect(t.db.select().from(schema.taskTestRuns).all()).toHaveLength(1);
  });

  it('refuses a run from another repository without saying the claim exists', () => {
    const id = implementing();
    const row = claim(id, 'a'.repeat(40));
    expect(
      code(() =>
        resolveCiClaim(t.db, { claimId: row.id, repo: 'mallory/x', run: goodRun('a'.repeat(40)) }),
      ),
    ).toBe('NOT_FOUND');
  });

  it('refuses a run on a different commit than the one claimed', () => {
    const id = implementing();
    const row = claim(id, 'a'.repeat(40));
    expect(
      resolveCiClaim(t.db, { claimId: row.id, repo: REPO, run: goodRun('c'.repeat(40)) }).status,
    ).toBe('refused');
    expect(getSpec(t.db, id)?.status).toBe('IMPLEMENTING');
  });

  it('refuses a green run that skipped the fail-before proof', () => {
    const id = implementing();
    const sha = 'a'.repeat(40);
    const row = claim(id, sha);
    const result = resolveCiClaim(t.db, {
      claimId: row.id,
      repo: REPO,
      run: { ...goodRun(sha), proof: null },
    });
    expect(result.status).toBe('refused');
    expect(result.reason).toMatch(/fail-before proof/);
  });

  it('records a failing run and leaves the task in progress', () => {
    const id = implementing();
    const sha = 'a'.repeat(40);
    const row = claim(id, sha);
    const result = resolveCiClaim(t.db, {
      claimId: row.id,
      repo: REPO,
      run: { ...goodRun(sha), passed: false, exitCode: 1, proof: null },
    });
    expect(result.status).toBe('refused');
    expect(t.db.select().from(schema.taskTestRuns).all()).toHaveLength(1);
    expect(listTasks(t.db, id).find((x) => x.task_key === 'TASK-001')?.status).toBe('in_progress');
  });

  it('answers a claim once', () => {
    const id = implementing();
    const sha = 'a'.repeat(40);
    const row = claim(id, sha);
    resolveCiClaim(t.db, { claimId: row.id, repo: REPO, run: goodRun(sha) });
    expect(
      code(() => resolveCiClaim(t.db, { claimId: row.id, repo: REPO, run: goodRun(sha) })),
    ).toBe('PRECONDITION_FAILED');
  });

  it('cannot rewrite a settled claim, even with direct SQL', () => {
    const id = implementing();
    const sha = 'a'.repeat(40);
    const row = claim(id, sha);
    resolveCiClaim(t.db, { claimId: row.id, repo: REPO, run: goodRun(sha) });
    expect(() => t.db.$client.prepare("UPDATE ci_claims SET status = 'pending'").run()).toThrow(
      /settled/,
    );
  });
});

describe('the runner, on a real repository', () => {
  function featureRepo(): { base: string; head: string } {
    git('init', '-q', '-b', 'main');
    write('src/existing.mjs', 'export const old = 1;\n');
    const base = commit('base');
    git('checkout', '-q', '-b', 'feature');
    write('src/gst.mjs', 'export const valid = (inv) => Boolean(inv.gstin);\n');
    write(
      'test/gst.test.mjs',
      "import { valid } from '../src/gst.mjs';\nprocess.exit(valid({ gstin: 'x' }) && !valid({}) ? 0 : 1);\n",
    );
    return { base, head: commit('Add GST validator') };
  }

  it('runs the gate with the fail-before proof from the merge base, and it passes', () => {
    const id = implementing();
    const { head } = featureRepo();
    claim(id, head);
    const [check] = checkCiClaims(pendingCiClaims(t.db, REPO), {
      repoDir: repo,
      base: 'main',
      command: 'node test/gst.test.mjs',
      fileCommand: 'node {files}',
    });
    expect(check?.outcome).toBe('ran');
    if (check?.outcome !== 'ran') return;
    expect(check.run.passed).toBe(true);
    expect(check.run.proof?.failed_before).toBe(true);
    expect(check.run.scope).not.toBeNull();

    const result = resolveCiClaim(t.db, { claimId: check.claim.id, repo: REPO, run: check.run });
    expect(result.status).toBe('passed');
    expect(getSpec(t.db, id)?.status).toBe('DONE');
  });

  it('refuses a test that passes before the change too', () => {
    const id = implementing();
    git('init', '-q', '-b', 'main');
    write('test/gst.test.mjs', 'process.exit(0);\n');
    commit('base');
    git('checkout', '-q', '-b', 'feature');
    write('src/gst.mjs', 'export const valid = () => true;\n');
    const head = commit('change that the test does not touch');
    claim(id, head);
    const [check] = checkCiClaims(pendingCiClaims(t.db, REPO), {
      repoDir: repo,
      base: 'main',
      command: 'node test/gst.test.mjs',
      fileCommand: 'node {files}',
    });
    if (check?.outcome !== 'ran') throw new Error('expected a run');
    expect(check.run.proof?.failed_before).toBe(false);
    expect(
      resolveCiClaim(t.db, { claimId: check.claim.id, repo: REPO, run: check.run }).status,
    ).toBe('refused');
  });

  it('leaves a claim for another commit to the run on that commit', () => {
    const id = implementing();
    featureRepo();
    claim(id, 'c'.repeat(40));
    const [check] = checkCiClaims(pendingCiClaims(t.db, REPO), {
      repoDir: repo,
      base: 'main',
      command: 'node test/gst.test.mjs',
    });
    expect(check?.outcome).toBe('skipped');
  });
});
