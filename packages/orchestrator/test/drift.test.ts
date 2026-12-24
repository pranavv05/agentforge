import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { TasksProposalSchema } from '@agentforge/contract';
import {
  checkDrift,
  completeTask,
  driftInputFromDb,
  getSpec,
  latestDriftCheck,
  recordDriftCheck,
  renderDrift,
  startTask,
  syncTasks,
  type DriftInput,
} from '../src/index.ts';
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
 * Drift watch against a real repository: a spec proven true at one commit, then the code
 * moves on. Each case changes one thing and checks the verdict names it.
 */

let repo: string;
let proven: string;

function git(...args: string[]): string {
  return execFileSync(
    'git',
    ['-c', 'user.name=T', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args],
    { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
  ).trim();
}
function write(path: string, contents: string): void {
  mkdirSync(join(repo, path, '..'), { recursive: true });
  writeFileSync(join(repo, path), contents);
}
function commit(message: string): string {
  git('add', '-A');
  git('commit', '-q', '-m', message);
  return git('rev-parse', 'HEAD');
}

const input = (): DriftInput => ({
  specId: 'spec_drifttest01',
  specTitle: 'GST validator',
  tests: [{ criterion_id: 'AC-001', test_ref: 'test/gst.test.mjs > validates', commit: proven }],
  citations: [
    { where: 'REQ-001', file: 'src/gst.mjs', line_start: 1, line_end: 1, symbol: 'valid' },
  ],
});
const check = (fileCommand: string | null = 'node {files}') =>
  checkDrift(input(), { repoDir: repo, fileCommand });

beforeEach(() => {
  repo = mkdtempSync(join(tmpdir(), 'agentforge-drift-'));
  git('init', '-q', '-b', 'main');
  write('src/gst.mjs', 'export const valid = (inv) => Boolean(inv.gstin);\n');
  write(
    'test/gst.test.mjs',
    "import { valid } from '../src/gst.mjs';\nprocess.exit(valid({ gstin: 'x' }) && !valid({}) ? 0 : 1);\n",
  );
  proven = commit('feature, proven by the gate');
});

afterEach(() => {
  rmSync(repo, { recursive: true, force: true });
});

describe('checkDrift', () => {
  it('reads fresh when tests exist, pass and are unchanged, and citations resolve', () => {
    write('README.md', 'unrelated\n');
    commit('unrelated change');
    const report = check();
    expect(report).toMatchObject({ status: 'fresh', tests_run: true, findings: [] });
  });

  it('is stale when the proving test is deleted', () => {
    git('rm', '-q', 'test/gst.test.mjs');
    commit('drop the test');
    const report = check();
    expect(report.status).toBe('stale');
    expect(report.findings[0]).toMatchObject({ kind: 'test-missing', criterion_id: 'AC-001' });
  });

  it('is stale when the proving test now fails', () => {
    write('src/gst.mjs', 'export const valid = () => true;\n');
    commit('break the validator');
    expect(check().findings.map((f) => f.kind)).toContain('test-failing');
    expect(check().status).toBe('stale');
  });

  it('is at risk when the test was edited after it proved the criterion', () => {
    write(
      'test/gst.test.mjs',
      "import { valid } from '../src/gst.mjs';\nprocess.exit(valid({ gstin: 'x' }) ? 0 : 1);\n",
    );
    commit('weaken the test');
    const report = check();
    expect(report.status).toBe('at_risk');
    expect(report.findings[0]).toMatchObject({ kind: 'test-changed' });
  });

  it('is at risk when a cited symbol moved, and stale when it is gone', () => {
    write('src/gst.mjs', '// header\nexport const valid = (inv) => Boolean(inv.gstin);\n');
    commit('move it down a line');
    expect(check(null)).toMatchObject({
      status: 'at_risk',
      findings: [{ kind: 'symbol-moved', detail: expect.stringContaining('now at line 2') }],
    });
    write('src/gst.mjs', 'export const isValid = (inv) => Boolean(inv.gstin);\n');
    commit('rename it');
    expect(check(null).findings.map((f) => f.kind)).toContain('symbol-missing');
  });

  it('is stale when a cited file is gone, and runs no tests without a command', () => {
    git('mv', 'src/gst.mjs', 'src/tax.mjs');
    commit('rename the file');
    const report = check(null);
    expect(report.tests_run).toBe(false);
    expect(report.findings.map((f) => f.kind)).toContain('citation-missing');
    expect(renderDrift([report])).toContain('1 stale');
  });
});

describe('drift from the database', () => {
  let ctx: TestDb;
  beforeEach(() => {
    ctx = makeTestDb();
  });
  afterEach(() => {
    ctx.cleanup();
  });

  it('builds its input from the gate-proven tests and records an append-only history', () => {
    const spec = makeSpec(ctx.db);
    driveTo(ctx.db, spec.id, 'READY_FOR_IMPLEMENTATION');
    syncTasks(ctx.db, spec.id, TasksProposalSchema.parse(samplePayload('tasks')));
    const version = () => getSpec(ctx.db, spec.id)?.version ?? 0;
    startTask(ctx.db, {
      specId: spec.id,
      taskKey: 'TASK-001',
      actor: AGENT,
      expectedVersion: version(),
    });
    completeTask(ctx.db, {
      specId: spec.id,
      taskKey: 'TASK-001',
      evidence: 'Added the validator in src/gst.mjs with test/gst.test.mjs covering AC-001.',
      actor: AGENT,
      expectedVersion: version(),
      commit: STUB_COMMIT,
      tests: [{ criterionId: 'AC-001', testRef: 'test/gst.test.mjs' }],
      gate: stubGate(),
    });

    const fromDb = driftInputFromDb(ctx.db, spec.id);
    expect(fromDb.tests).toEqual([
      { criterion_id: 'AC-001', test_ref: 'test/gst.test.mjs', commit: STUB_COMMIT },
    ]);

    expect(latestDriftCheck(ctx.db, spec.id)).toBeNull();
    const report = checkDrift(fromDb, { repoDir: repo, fileCommand: 'node {files}' });
    expect(report.status).toBe('fresh');
    recordDriftCheck(ctx.db, report, 'ci');
    git('rm', '-q', 'test/gst.test.mjs');
    commit('drop the test');
    recordDriftCheck(ctx.db, checkDrift(fromDb, { repoDir: repo }), 'ci');
    expect(latestDriftCheck(ctx.db, spec.id)?.status).toBe('stale');

    expect(() => ctx.db.$client.prepare("UPDATE drift_checks SET status = 'fresh'").run()).toThrow(
      /append-only/,
    );
  });
});
