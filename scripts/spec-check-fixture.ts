/**
 * Builds a governed repository for the spec check to test itself against, in CI.
 *
 *   npx tsx scripts/spec-check-fixture.ts <dir>
 *
 * Creates `<dir>/origin.git` (a bare remote with `main`) and `<dir>/work`, a clone with
 * three branches: `feature`, which implements the approved spec in scope with a test that
 * fails before and passes after; `drift`, which also edits a file no task cites; and `rot`,
 * where a later commit deletes the test that proved the spec, for drift watch.
 * Prints `key_id=<id>` for $GITHUB_OUTPUT. The approved spec and its gate run come from
 * the orchestrator's own test helpers, through the real state machine.
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { TasksProposalSchema } from '@agentforge/contract';
import {
  buildSpecLock,
  completeTask,
  getSpec,
  loadOrCreateSigner,
  startTask,
  syncTasks,
  writeSpecLockFiles,
} from '@agentforge/orchestrator';
import {
  AGENT,
  STUB_COMMIT,
  driveTo,
  makeSpec,
  makeTestDb,
  samplePayload,
  stubGate,
} from '../packages/orchestrator/test/helpers.ts';

const target = process.argv[2];
if (target === undefined) {
  console.error('usage: npx tsx scripts/spec-check-fixture.ts <dir>');
  process.exit(2);
}
const root = resolve(target);
rmSync(root, { recursive: true, force: true });
mkdirSync(root, { recursive: true });
const origin = join(root, 'origin.git');
const work = join(root, 'work');

const git = (cwd: string, ...args: string[]): string =>
  execFileSync(
    'git',
    [
      '-c',
      'user.name=Fixture',
      '-c',
      'user.email=fixture@example.com',
      '-c',
      'commit.gpgsign=false',
      ...args,
    ],
    { cwd, encoding: 'utf8' },
  ).trim();
const write = (path: string, contents: string): void => {
  mkdirSync(join(work, path, '..'), { recursive: true });
  writeFileSync(join(work, path), contents);
};

execFileSync('git', ['init', '-q', '--bare', '-b', 'main', origin]);
mkdirSync(work);
git(work, 'init', '-q', '-b', 'main');
git(work, 'remote', 'add', 'origin', origin);
write('src/existing.mjs', 'export const old = 1;\n');
git(work, 'add', '-A');
git(work, 'commit', '-q', '-m', 'base');
git(work, 'push', '-q', 'origin', 'main');

const { db, cleanup } = makeTestDb();
const spec = makeSpec(db);
driveTo(db, spec.id, 'READY_FOR_IMPLEMENTATION');
syncTasks(db, spec.id, TasksProposalSchema.parse(samplePayload('tasks')));
const version = (): number => getSpec(db, spec.id)?.version ?? 0;
startTask(db, { specId: spec.id, taskKey: 'TASK-001', actor: AGENT, expectedVersion: version() });
completeTask(db, {
  specId: spec.id,
  taskKey: 'TASK-001',
  evidence: 'Added the GST validator in src/gst.mjs with test/gst.test.mjs covering AC-001.',
  actor: AGENT,
  expectedVersion: version(),
  commit: STUB_COMMIT,
  tests: [{ criterionId: 'AC-001', testRef: 'test/gst.test.mjs' }],
  gate: stubGate(),
});
const signer = loadOrCreateSigner(join(root, 'signing.key'));
const lock = buildSpecLock(db, spec.id, { signer, actor: 'fixture@example.com' });
cleanup();

git(work, 'checkout', '-q', '-b', 'feature');
write('src/gst.mjs', 'export const valid = (invoice) => Boolean(invoice.gstin);\n');
write(
  'test/gst.test.mjs',
  "import { valid } from '../src/gst.mjs';\nprocess.exit(valid({ gstin: 'x' }) && !valid({}) ? 0 : 1);\n",
);
writeSpecLockFiles(work, lock, signer);
git(work, 'add', '-A');
git(work, 'commit', '-q', '-m', 'Add GST validator');

git(work, 'checkout', '-q', '-b', 'drift');
write('src/existing.mjs', 'export const old = 2;\n');
git(work, 'commit', '-q', '-am', 'also change a file no task cites');
git(work, 'checkout', '-q', 'feature');
git(work, 'checkout', '-q', '-b', 'rot');
git(work, 'rm', '-q', 'test/gst.test.mjs');
git(work, 'commit', '-q', '-m', 'later: the test that proved AC-001 is deleted');
git(work, 'checkout', '-q', 'feature');

console.log(`key_id=${signer.keyId}`);
