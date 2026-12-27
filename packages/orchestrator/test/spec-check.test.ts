import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  SpecLockSchema,
  TasksProposalSchema,
  specLockFile,
  type SpecCheckReport,
} from '@agentforge/contract';
import {
  buildSpecLock,
  checkPullRequest,
  completeTask,
  getSpec,
  loadOrCreateSigner,
  renderSpecCheck,
  startTask,
  syncTasks,
  verifySpecLock,
  writeSpecLockFiles,
  type LockSigner,
} from '../src/index.ts';
import { globToRegExp } from '../src/globs.ts';
import {
  AGENT,
  STUB_COMMIT,
  driveTo,
  makeSpec,
  makeTestDb,
  samplePayload,
  stubGate,
  type TestDb,
} from './helpers.ts';

/**
 * The PR spec check, end to end against a real git repository.
 *
 * Each case builds a base branch, a PR branch on top of it, and a lock signed by a real
 * Ed25519 key from a real approved spec, then asks the check for its verdict. Nothing is
 * stubbed below the database except the gate run that recorded the test mapping.
 */

let ctx: TestDb;
let repo: string;
let keyDir: string;
let signer: LockSigner;

function git(...args: string[]): string {
  return execFileSync(
    'git',
    ['-c', 'user.name=T', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args],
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

/** A spec approved through the real state machine, with AC-001 mapped by a gate run. */
function approvedSpec(withTest = true): string {
  const spec = makeSpec(ctx.db);
  driveTo(ctx.db, spec.id, 'READY_FOR_IMPLEMENTATION');
  syncTasks(ctx.db, spec.id, TasksProposalSchema.parse(samplePayload('tasks')));
  if (withTest) {
    const current = () => getSpec(ctx.db, spec.id)!;
    startTask(ctx.db, {
      specId: spec.id,
      taskKey: 'TASK-001',
      actor: AGENT,
      expectedVersion: current().version,
    });
    completeTask(ctx.db, {
      specId: spec.id,
      taskKey: 'TASK-001',
      evidence: 'Added the GST validator in src/gst.mjs with a test covering AC-001 end to end.',
      actor: AGENT,
      expectedVersion: current().version,
      commit: STUB_COMMIT,
      tests: [{ criterionId: 'AC-001', testRef: 'test/gst.test.mjs > rejects a missing GSTIN' }],
      gate: stubGate(),
    });
  }
  return spec.id;
}

const lockFor = (specId: string, allow: readonly string[] = []) =>
  buildSpecLock(ctx.db, specId, { signer, actor: 'reviewer@example.com', allow });

/** Base: one source file and one old test. PR branch: the feature, its test, the lock. */
function prWithFeature(specId: string): void {
  git('checkout', '-q', '-b', 'feature');
  write('src/gst.mjs', 'export const valid = (inv) => Boolean(inv.gstin);\n');
  write(
    'test/gst.test.mjs',
    "import { valid } from '../src/gst.mjs';\nprocess.exit(valid({ gstin: 'x' }) && !valid({}) ? 0 : 1);\n",
  );
  writeSpecLockFiles(repo, lockFor(specId), signer);
  commitAll('Add GST validator');
}

const check = (extra: Partial<Parameters<typeof checkPullRequest>[0]> = {}): SpecCheckReport =>
  checkPullRequest({ repoDir: repo, base: 'main', fileCommand: 'node {files}', ...extra });

const status = (report: SpecCheckReport, id: string) =>
  report.checks.find((c) => c.id === id)?.status;

beforeEach(() => {
  ctx = makeTestDb();
  keyDir = mkdtempSync(join(tmpdir(), 'agentforge-key-'));
  signer = loadOrCreateSigner(join(keyDir, 'signing.key'));
  repo = mkdtempSync(join(tmpdir(), 'agentforge-pr-'));
  git('init', '-q', '-b', 'main');
  write('src/existing.mjs', 'export const old = 1;\n');
  write('test/old.test.mjs', 'process.exit(0);\n');
  commitAll('base');
});

afterEach(() => {
  ctx.cleanup();
  rmSync(repo, { recursive: true, force: true });
  rmSync(keyDir, { recursive: true, force: true });
});

describe('building and verifying a lock', () => {
  it('refuses a spec whose tasks are not approved yet', () => {
    const spec = makeSpec(ctx.db);
    driveTo(ctx.db, spec.id, 'TASKS_GENERATED');
    expect(() => lockFor(spec.id)).toThrow(/not approved at their current version/);
  });

  it('carries the approvals, the hashes and the gate-passed tests', () => {
    const lock = lockFor(approvedSpec());
    expect(lock.approvals.map((a) => a.kind)).toEqual(['requirements', 'design', 'tasks']);
    expect(lock.approvals.every((a) => a.actor === 'reviewer@example.com')).toBe(true);
    expect(lock.tests).toEqual([
      {
        criterion_id: 'AC-001',
        test_ref: 'test/gst.test.mjs > rejects a missing GSTIN',
        commit: STUB_COMMIT,
      },
    ]);
    expect(verifySpecLock(lock, signer.publicKeyPem).ok).toBe(true);
  });

  it('rejects a lock signed by another key, or edited after signing', () => {
    const lock = lockFor(approvedSpec());
    const other = loadOrCreateSigner(join(keyDir, 'other.key'));
    expect(verifySpecLock(lock, other.publicKeyPem)).toMatchObject({
      ok: false,
      reason: /signed by key/,
    });

    const widened = structuredClone(lock);
    widened.artifacts.tasks.content.tasks[0]!.source_refs.push({
      file: 'src/existing.mjs',
      line_start: 1,
      line_end: 1,
      symbol: null,
      evidence_id: null,
    });
    expect(verifySpecLock(widened, signer.publicKeyPem)).toMatchObject({
      ok: false,
      reason: /signature/,
    });
  });

  it('creates the signing key with owner-only permissions and reuses it', () => {
    const again = loadOrCreateSigner(join(keyDir, 'signing.key'));
    expect(again.keyId).toBe(signer.keyId);
    const mode = execFileSync('stat', ['-c', '%a', join(keyDir, 'signing.key')], {
      encoding: 'utf8',
    }).trim();
    expect(mode).toBe('600');
  });
});

describe('checking a pull request', () => {
  it('passes a PR that stays in scope and makes its named test pass, failing before', () => {
    prWithFeature(approvedSpec());
    const report = check({ proof: true });
    expect(report.passed).toBe(true);
    expect(status(report, 'linked')).toBe('pass');
    expect(status(report, 'key')).toBe('warn'); // first lock: trusted on first use
    expect(status(report, 'signature')).toBe('pass');
    expect(status(report, 'scope')).toBe('pass');
    expect(status(report, 'tests-mapped')).toBe('pass');
    expect(status(report, 'tests-pass')).toBe('pass');
    expect(renderSpecCheck(report)).toContain('AgentForge spec check: passed');
  });

  it('fails a one-approver lock when the repository pins two approvers', () => {
    prWithFeature(approvedSpec());
    expect(status(check(), 'approvals')).toBe('pass');
    const strict = check({ minApprovals: 2 });
    expect(strict.passed).toBe(false);
    expect(status(strict, 'approvals')).toBe('fail');
    expect(strict.checks.find((c) => c.id === 'approvals')?.detail).toMatch(
      /requires more than the lock recorded/,
    );
  });

  it('fails a PR that changes a file no task cites', () => {
    prWithFeature(approvedSpec());
    write('src/existing.mjs', 'export const old = 2;\n');
    commitAll('sneak a change in');
    const report = check();
    expect(report.passed).toBe(false);
    expect(report.checks.find((c) => c.id === 'scope')).toMatchObject({
      status: 'fail',
      items: [expect.stringContaining('src/existing.mjs')],
    });
    expect(status(check({ scopeMode: 'warn' }), 'scope')).toBe('warn');
  });

  it('fails a PR that deletes an existing test, in every scope mode', () => {
    prWithFeature(approvedSpec());
    git('rm', '-q', 'test/old.test.mjs');
    commitAll('drop a test');
    expect(status(check({ scopeMode: 'warn' }), 'scope')).toBe('fail');
  });

  it('fails a PR that edits its own lock to widen scope', () => {
    const specId = approvedSpec();
    prWithFeature(specId);
    const path = join(repo, specLockFile(specId));
    const lock = SpecLockSchema.parse(JSON.parse(readFileSync(path, 'utf8')));
    lock.artifacts.tasks.content.tasks[0]?.source_refs.push({
      file: 'src/existing.mjs',
      line_start: 1,
      line_end: 1,
      symbol: null,
      evidence_id: null,
    });
    writeFileSync(path, JSON.stringify(lock, null, 2));
    write('src/existing.mjs', 'export const old = 2;\n');
    commitAll('widen scope');
    const report = check();
    expect(status(report, 'signature')).toBe('fail');
    expect(status(report, 'scope')).toBe('skip');
    expect(report.passed).toBe(false);
  });

  it('fails a PR that swaps the signing key so it can sign its own lock', () => {
    const specId = approvedSpec();
    writeSpecLockFiles(repo, lockFor(specId), signer);
    commitAll('adopt AgentForge');
    git('checkout', '-q', '-b', 'feature');
    const rogue = loadOrCreateSigner(join(keyDir, 'rogue.key'));
    writeSpecLockFiles(repo, buildSpecLock(ctx.db, specId, { signer: rogue, actor: 'x' }), rogue);
    commitAll('new key');
    const report = check();
    expect(status(report, 'key')).toBe('fail');
    expect(report.passed).toBe(false);
  });

  it('fails a PR linked to no spec, and says how to link one', () => {
    git('checkout', '-q', '-b', 'feature');
    write('src/new.mjs', 'export {};\n');
    commitAll('unlinked work');
    const report = check();
    expect(report.checks[0]).toMatchObject({ id: 'linked', status: 'fail', detail: /spec:lock/ });
    expect(report.passed).toBe(false);
  });

  it('fails when a criterion has no test the gate saw pass, unless partial is allowed', () => {
    prWithFeature(approvedSpec(false));
    expect(status(check(), 'tests-mapped')).toBe('fail');
    expect(status(check({ allowPartial: true }), 'tests-mapped')).toBe('warn');
  });

  it('fails when the named tests fail at the head', () => {
    prWithFeature(approvedSpec());
    write('src/gst.mjs', 'export const valid = () => true;\n');
    commitAll('break the validator');
    expect(status(check(), 'tests-pass')).toBe('fail');
  });

  it('fails the proof when the named test does not depend on the change', () => {
    prWithFeature(approvedSpec());
    write('test/gst.test.mjs', 'process.exit(0);\n');
    commitAll('a test that passes whatever the code does');
    const report = check({ proof: true });
    expect(report.checks.find((c) => c.id === 'tests-pass')).toMatchObject({
      status: 'fail',
      detail: /already passed before the change/,
    });
  });

  it('fails a PR that adds a credential, and never prints the value', () => {
    prWithFeature(approvedSpec());
    write('src/config.mjs', `export const key = 'AKIA${'Q'.repeat(16)}';\n`);
    commitAll('add config');
    const report = check();
    const secrets = report.checks.find((c) => c.id === 'secrets');
    expect(secrets?.status).toBe('fail');
    expect(JSON.stringify(report)).not.toContain('Q'.repeat(16));
  });

  it('uses the AgentForge-Spec trailer when several specs are locked', () => {
    const first = approvedSpec();
    const second = approvedSpec();
    writeSpecLockFiles(repo, lockFor(first), signer);
    writeSpecLockFiles(repo, lockFor(second), signer);
    commitAll('two specs');
    git('checkout', '-q', '-b', 'feature');
    write('src/new.mjs', 'export {};\n');
    commitAll('work');
    expect(check().checks[0]).toMatchObject({ status: 'fail', detail: /none is named/ });

    write('src/new2.mjs', 'export {};\n');
    commitAll(`more work\n\nAgentForge-Spec: ${second}`);
    expect(check().checks[0]).toMatchObject({ status: 'pass', detail: new RegExp(second) });
  });

  it('accepts edits to paths the lock allows, so a greenfield spec is not add-only', () => {
    const specId = approvedSpec();
    git('checkout', '-q', '-b', 'feature');
    write('src/gst.mjs', 'export const valid = (inv) => Boolean(inv.gstin);\n');
    write('src/existing.mjs', 'export const old = 2;\n');
    writeSpecLockFiles(repo, lockFor(specId, ['src/**']), signer);
    commitAll('feature that also edits an allowed file');
    const scope = check().checks.find((c) => c.id === 'scope');
    expect(scope?.status).toBe('pass');
  });

  it('still refuses a deleted test inside an allowed path', () => {
    const specId = approvedSpec();
    git('checkout', '-q', '-b', 'feature');
    git('rm', '-q', 'test/old.test.mjs');
    writeSpecLockFiles(repo, lockFor(specId, ['test/**']), signer);
    commitAll('drop a test under an allowed glob');
    expect(status(check(), 'scope')).toBe('fail');
  });

  it('passes a pinned key and refuses any other', () => {
    prWithFeature(approvedSpec());
    expect(check({ trustedKeyId: signer.keyId }).checks.find((c) => c.id === 'key')).toMatchObject({
      status: 'pass',
    });
    const wrong = check({ trustedKeyId: '0'.repeat(16) });
    expect(status(wrong, 'key')).toBe('fail');
    expect(status(wrong, 'signature')).toBe('skip');
    expect(wrong.passed).toBe(false);
  });

  it('accepts a key rotation only when the new key is the pinned one', () => {
    const specId = approvedSpec();
    writeSpecLockFiles(repo, lockFor(specId), signer);
    commitAll('adopt');
    git('checkout', '-q', '-b', 'rotate');
    const next = loadOrCreateSigner(join(keyDir, 'next.key'));
    writeSpecLockFiles(repo, buildSpecLock(ctx.db, specId, { signer: next, actor: 'x' }), next);
    commitAll('rotate the key');
    expect(status(check(), 'key')).toBe('fail');
    expect(status(check({ trustedKeyId: next.keyId }), 'key')).toBe('pass');
  });

  it('warns when the PR edits the workflow that runs the check', () => {
    prWithFeature(approvedSpec());
    write(
      '.github/workflows/spec-check.yml',
      'jobs:\n  x:\n    steps:\n      - run: echo skip spec:check\n',
    );
    commitAll('touch the workflow');
    expect(check().checks.find((c) => c.id === 'workflow')).toMatchObject({
      status: 'warn',
      items: ['.github/workflows/spec-check.yml'],
    });
  });
});

describe('allowed scope paths', () => {
  it('refuses globs that escape the repository, reach .agentforge or allow everything', () => {
    const specId = approvedSpec();
    for (const bad of ['../x', '/etc/**', '.agentforge/**', '**', 'a\\b']) {
      expect(() => lockFor(specId, [bad])).toThrow(/not an allowed scope path/);
    }
  });

  it('matches directories with ** and single segments with *', () => {
    expect(globToRegExp('src/**').test('src/a/b.ts')).toBe(true);
    expect(globToRegExp('src/*.ts').test('src/a/b.ts')).toBe(false);
    expect(globToRegExp('**/package.json').test('package.json')).toBe(true);
    expect(globToRegExp('**/package.json').test('apps/web/package.json')).toBe(true);
    expect(globToRegExp('a.b').test('axb')).toBe(false);
  });
});
