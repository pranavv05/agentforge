/**
 * Drift watch: re-checks approved specs against the code, after merges.
 *
 *   npm run spec:drift -- [--repo .] [--test-command "npm test"] [--json out.json]
 *       In CI: checks every signed lock under .agentforge/specs/ against HEAD.
 *
 *   npm run spec:drift -- --spec <id> | --all [--repo dir] [--test-command "..."]
 *       On the AgentForge machine: checks specs from the database and records each
 *       verdict, so the app shows whether a spec still holds.
 *
 * A spec is stale when a test that proved one of its criteria is gone or now fails, or
 * a file or symbol it cites is gone; at risk when a proven test was edited or a cited
 * symbol moved. Exits 1 when any spec is stale.
 */
import { appendFileSync, writeFileSync } from 'node:fs';
import { execFileSync, spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { SPEC_LOCK_KEY_FILE } from '@agentforge/contract';
import { createDb } from '@agentforge/db';
import {
  checkDrift,
  defaultFileCommand,
  driftInputFromDb,
  driftInputFromLock,
  getSpec,
  listSpecs,
  recordDriftCheck,
  renderDrift,
  verifySpecLock,
  type DriftReport,
} from '@agentforge/orchestrator';

const args = process.argv.slice(2);
function flag(name: string): string | undefined {
  const at = args.indexOf(`--${name}`);
  if (at === -1) return undefined;
  const value = args[at + 1];
  args.splice(at, value === undefined ? 1 : 2);
  return value;
}
function bool(name: string): boolean {
  const at = args.indexOf(`--${name}`);
  if (at === -1) return false;
  args.splice(at, 1);
  return true;
}

const all = bool('all');
const specId = flag('spec');
const repoFlag = flag('repo');
const testCommand = flag('test-command');
const jsonOut = flag('json');
const fileCommand =
  testCommand === undefined || testCommand.trim() === '' ? null : defaultFileCommand(testCommand);

function fromLocks(repoDir: string): DriftReport[] {
  const show = (path: string): string | null => {
    const r = spawnSync('git', ['show', `HEAD:${path}`], { cwd: repoDir, encoding: 'utf8' });
    return r.status === 0 ? r.stdout : null;
  };
  const key = show(SPEC_LOCK_KEY_FILE);
  const locks = execFileSync(
    'git',
    ['ls-tree', '-r', '--name-only', 'HEAD', '.agentforge/specs/'],
    {
      cwd: repoDir,
      encoding: 'utf8',
    },
  )
    .split('\n')
    .filter((p) => p.endsWith('.lock.json'));
  if (locks.length === 0) {
    console.error('spec:drift: no spec locks under .agentforge/specs/ at HEAD');
    process.exit(2);
  }
  if (key === null) {
    console.error(
      `spec:drift: ${SPEC_LOCK_KEY_FILE} is not committed, so the locks cannot be verified`,
    );
    process.exit(2);
  }
  return locks.map((path) => {
    let raw: unknown = null;
    try {
      raw = JSON.parse(show(path) ?? 'null');
    } catch {
      raw = null;
    }
    const verdict = verifySpecLock(raw, key);
    if (!verdict.ok) {
      // A lock that does not verify cannot say what the code owes; report it as stale.
      return {
        spec_id: path,
        spec_title: path,
        commit: execFileSync('git', ['rev-parse', 'HEAD'], {
          cwd: repoDir,
          encoding: 'utf8',
        }).trim(),
        status: 'stale',
        tests_run: false,
        findings: [
          { kind: 'citation-missing', file: path, criterion_id: null, detail: verdict.reason },
        ],
        checked: { tests: 0, citations: 0 },
      } satisfies DriftReport;
    }
    return checkDrift(driftInputFromLock(verdict.lock), { repoDir, fileCommand });
  });
}

function fromDb(): DriftReport[] {
  const db = createDb();
  const ids =
    specId !== undefined
      ? [specId]
      : listSpecs(db, { status: null, mode: 'brownfield', limit: 100, offset: 0 })
          .specs.filter((s) => s.repoPath !== null && ['IMPLEMENTING', 'DONE'].includes(s.status))
          .map((s) => s.id);
  const reports: DriftReport[] = [];
  for (const id of ids) {
    const spec = getSpec(db, id);
    const repoDir = repoFlag !== undefined ? resolve(repoFlag) : spec?.repoPath;
    if (spec === undefined || repoDir === null || repoDir === undefined) {
      console.error(`spec:drift: spec ${id} has no repository; pass --repo <dir>`);
      process.exit(2);
    }
    const report = checkDrift(driftInputFromDb(db, id), { repoDir, fileCommand });
    recordDriftCheck(db, report, process.env['USER'] ?? 'spec:drift');
    reports.push(report);
  }
  db.$client.close();
  return reports;
}

try {
  const reports = specId !== undefined || all ? fromDb() : fromLocks(resolve(repoFlag ?? '.'));
  const markdown = renderDrift(reports);
  console.log(markdown);
  const summary = process.env['GITHUB_STEP_SUMMARY'];
  if (summary !== undefined && summary !== '') appendFileSync(summary, markdown);
  if (jsonOut !== undefined) {
    writeFileSync(resolve(jsonOut), `${JSON.stringify(reports, null, 2)}\n`);
  }
  process.exit(reports.some((r) => r.status === 'stale') ? 1 : 0);
} catch (error) {
  console.error(`spec:drift: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(2);
}
