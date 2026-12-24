import { execFileSync, spawnSync } from 'node:child_process';
import {
  containsSymbol,
  DesignProposalSchema,
  RequirementsProposalSchema,
  type SpecLock,
  type SpecLockTest,
  TasksProposalSchema,
  ValidationError,
} from '@agentforge/contract';
import { type Db, parseJsonColumn, schema, toJsonColumn } from '@agentforge/db';
import { desc, eq } from 'drizzle-orm';
import { z } from 'zod';
import { getHeadArtifact } from './artifacts.ts';
import { newId } from './ids.ts';
import { gateTests } from './spec-lock.ts';
import { requireSpecById } from './specs.ts';
import { type TestRef, runNamedTests, testFileOf } from './test-gate.ts';

/**
 * Drift watch: is an approved spec still true of the code?
 *
 * The 2026 study of how teams use spec-driven development found specs decay after the
 * feature ships: "the code part will be mutated, and the spec will be left alone". No
 * rival checks for it. This does, deterministically, against a commit:
 *
 * - every test the gate saw prove a criterion still exists (stale if not), still passes
 *   when a test command is given (stale if not), and is unchanged since it was proven
 *   (at risk if changed: an edited test may no longer test the criterion);
 * - every citation in the approved requirements, design and tasks still resolves: the file
 *   exists and the cited symbol is still inside the cited lines (stale if the file or the
 *   symbol is gone, at risk if the symbol moved).
 *
 * Inputs come from the database (a spec's head artifacts and gate runs) or from a signed
 * spec lock, so it runs on the server and in CI after every merge alike.
 */

export const DRIFT_STATUSES = ['fresh', 'at_risk', 'stale'] as const;
export type DriftStatus = (typeof DRIFT_STATUSES)[number];

export const DriftFindingSchema = z.strictObject({
  kind: z.enum([
    'test-missing',
    'test-failing',
    'test-changed',
    'citation-missing',
    'symbol-missing',
    'symbol-moved',
  ]),
  file: z.string(),
  criterion_id: z.string().nullable(),
  detail: z.string(),
});
export type DriftFinding = z.infer<typeof DriftFindingSchema>;

const STALE_KINDS: ReadonlySet<DriftFinding['kind']> = new Set([
  'test-missing',
  'test-failing',
  'citation-missing',
  'symbol-missing',
]);

export interface DriftCitation {
  /** Where the citation sits, e.g. `REQ-002` or `TASK-001`, for the message. */
  readonly where: string;
  readonly file: string;
  readonly line_start: number;
  readonly line_end: number;
  readonly symbol: string | null;
}

export interface DriftInput {
  readonly specId: string;
  readonly specTitle: string;
  readonly tests: readonly SpecLockTest[];
  readonly citations: readonly DriftCitation[];
}

export interface DriftOptions {
  readonly repoDir: string;
  readonly head?: string;
  /** The command that runs some test files, with `{files}`. Unset skips running them. */
  readonly fileCommand?: string | null;
  readonly timeoutMs?: number;
}

export interface DriftReport {
  readonly spec_id: string;
  readonly spec_title: string;
  readonly commit: string;
  readonly status: DriftStatus;
  readonly tests_run: boolean;
  readonly findings: readonly DriftFinding[];
  readonly checked: { readonly tests: number; readonly citations: number };
}

function git(repoDir: string, args: readonly string[]): string {
  return execFileSync('git', args, {
    cwd: repoDir,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

function showAt(repoDir: string, commit: string, path: string): string | null {
  const r = spawnSync('git', ['show', `${commit}:${path}`], {
    cwd: repoDir,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
  return r.status === 0 ? r.stdout : null;
}

function isCommit(repoDir: string, ref: string): boolean {
  return (
    spawnSync('git', ['cat-file', '-e', `${ref}^{commit}`], { cwd: repoDir, stdio: 'ignore' })
      .status === 0
  );
}

export function checkDrift(input: DriftInput, options: DriftOptions): DriftReport {
  const repoDir = git(options.repoDir, ['rev-parse', '--show-toplevel']).trim();
  const head = git(repoDir, ['rev-parse', '--verify', `${options.head ?? 'HEAD'}^{commit}`]).trim();
  const findings: DriftFinding[] = [];

  // Tests: present, unchanged since proven, passing.
  const present: SpecLockTest[] = [];
  for (const test of input.tests) {
    const file = testFileOf(test.test_ref);
    if (showAt(repoDir, head, file) === null) {
      findings.push({
        kind: 'test-missing',
        file,
        criterion_id: test.criterion_id,
        detail: `the test that proved ${test.criterion_id} is gone`,
      });
      continue;
    }
    present.push(test);
    if (isCommit(repoDir, test.commit)) {
      const changed = git(repoDir, ['diff', '--name-only', test.commit, head, '--', file]).trim();
      if (changed.length > 0) {
        findings.push({
          kind: 'test-changed',
          file,
          criterion_id: test.criterion_id,
          detail: `changed since it proved ${test.criterion_id} at ${test.commit.slice(0, 12)}`,
        });
      }
    }
  }

  const fileCommand = options.fileCommand ?? null;
  let testsRun = false;
  if (fileCommand !== null && fileCommand.trim() !== '' && present.length > 0) {
    // Only run at the commit being judged: the checkout must be that commit.
    const checkedOut = git(repoDir, ['rev-parse', 'HEAD']).trim();
    if (checkedOut !== head) {
      throw new ValidationError(
        `tests can only run against the checked-out commit; HEAD is ${checkedOut.slice(0, 12)}, ` +
          `not ${head.slice(0, 12)}`,
      );
    }
    testsRun = true;
    const command = fileCommand.includes('{files}') ? fileCommand : `${fileCommand} {files}`;
    // One run per file, so a failure names the criterion it breaks.
    const byFile = new Map<string, SpecLockTest[]>();
    for (const t of present) {
      const file = testFileOf(t.test_ref);
      byFile.set(file, [...(byFile.get(file) ?? []), t]);
    }
    for (const [file, tests] of byFile) {
      const refs: TestRef[] = tests.map((t) => ({ criterionId: t.criterion_id, testRef: file }));
      const run = runNamedTests(repoDir, refs, command, options.timeoutMs ?? 10 * 60 * 1000, head);
      if (run.exitCode !== 0) {
        for (const t of tests) {
          findings.push({
            kind: 'test-failing',
            file,
            criterion_id: t.criterion_id,
            detail: `the test for ${t.criterion_id} now fails (exit ${String(run.exitCode)})`,
          });
        }
      }
    }
  }

  // Citations: file exists, symbol still inside the cited lines.
  for (const c of input.citations) {
    const text = showAt(repoDir, head, c.file);
    if (text === null) {
      findings.push({
        kind: 'citation-missing',
        file: c.file,
        criterion_id: null,
        detail: `${c.where} cites ${c.file}, which no longer exists`,
      });
      continue;
    }
    if (c.symbol === null || c.symbol.trim() === '') continue;
    const lines = text.split('\n');
    const cited = lines.slice(c.line_start - 1, c.line_end).join('\n');
    if (containsSymbol(cited, c.symbol)) continue;
    const at = lines.findIndex((line) => containsSymbol(line, c.symbol ?? ''));
    findings.push(
      at === -1
        ? {
            kind: 'symbol-missing',
            file: c.file,
            criterion_id: null,
            detail: `${c.where} cites ${c.symbol} in ${c.file}, which is no longer there`,
          }
        : {
            kind: 'symbol-moved',
            file: c.file,
            criterion_id: null,
            detail: `${c.where} cites ${c.symbol} at lines ${String(c.line_start)}-${String(c.line_end)}; it is now at line ${String(at + 1)}`,
          },
    );
  }

  const status: DriftStatus = findings.some((f) => STALE_KINDS.has(f.kind))
    ? 'stale'
    : findings.length > 0
      ? 'at_risk'
      : 'fresh';
  return {
    spec_id: input.specId,
    spec_title: input.specTitle,
    commit: head,
    status,
    tests_run: testsRun,
    findings,
    checked: { tests: input.tests.length, citations: input.citations.length },
  };
}

interface Ref {
  file: string;
  line_start: number;
  line_end: number;
  symbol: string | null;
}
const cite = (where: string, refs: readonly Ref[]): DriftCitation[] =>
  refs.map((r) => ({
    where,
    file: r.file,
    line_start: r.line_start,
    line_end: r.line_end,
    symbol: r.symbol,
  }));

/** Citations from approved content: requirements, design sections and tasks. */
function citationsOf(
  requirements: z.infer<typeof RequirementsProposalSchema> | null,
  design: z.infer<typeof DesignProposalSchema> | null,
  tasks: z.infer<typeof TasksProposalSchema> | null,
): DriftCitation[] {
  return [
    ...(requirements?.requirements.flatMap((r) => cite(r.id, r.source_refs)) ?? []),
    ...(design?.sections.flatMap((s) => cite(s.id, s.source_refs)) ?? []),
    ...(tasks?.tasks.flatMap((t) => cite(t.id, t.source_refs)) ?? []),
  ];
}

/** What a signed lock commits the code to. */
export function driftInputFromLock(lock: SpecLock): DriftInput {
  return {
    specId: lock.spec.id,
    specTitle: lock.spec.title,
    tests: lock.tests,
    citations: citationsOf(
      lock.artifacts.requirements.content,
      lock.artifacts.design.content,
      lock.artifacts.tasks.content,
    ),
  };
}

/** What a spec in the database commits the code to: head artifacts and gate-proven tests. */
export function driftInputFromDb(db: Db, specId: string): DriftInput {
  const spec = requireSpecById(db, specId);
  const parse = <T extends z.ZodType>(
    kind: 'requirements' | 'design' | 'tasks',
    s: T,
  ): z.infer<T> | null => {
    const head = getHeadArtifact(db, specId, kind);
    return head === undefined ? null : s.parse(JSON.parse(head.contentJson));
  };
  return {
    specId,
    specTitle: spec.title,
    tests: gateTests(db, specId),
    citations: citationsOf(
      parse('requirements', RequirementsProposalSchema),
      parse('design', DesignProposalSchema),
      parse('tasks', TasksProposalSchema),
    ),
  };
}

export interface DriftCheckRow {
  readonly id: string;
  readonly spec_id: string;
  readonly commit_sha: string;
  readonly status: DriftStatus;
  readonly findings: readonly DriftFinding[];
  readonly tests_run: boolean;
  readonly checked_by: string;
  readonly created_at: string;
}

const toRow = (row: typeof schema.driftChecks.$inferSelect): DriftCheckRow => ({
  id: row.id,
  spec_id: row.specId,
  commit_sha: row.commitSha,
  status: row.status,
  findings: parseJsonColumn(z.array(DriftFindingSchema), row.findings, 'drift_checks.findings'),
  tests_run: row.testsRun === 1,
  checked_by: row.checkedBy,
  created_at: row.createdAt,
});

/** Records a check; append-only, so the history of a spec going stale is kept. */
export function recordDriftCheck(db: Db, report: DriftReport, checkedBy: string): DriftCheckRow {
  const row = {
    id: newId('drift'),
    specId: report.spec_id,
    commitSha: report.commit,
    status: report.status,
    findings: toJsonColumn(report.findings),
    testsRun: report.tests_run ? 1 : 0,
    checkedBy,
    createdAt: new Date().toISOString(),
  };
  db.insert(schema.driftChecks).values(row).run();
  return toRow(row);
}

export function latestDriftCheck(db: Db, specId: string): DriftCheckRow | null {
  const row = db
    .select()
    .from(schema.driftChecks)
    .where(eq(schema.driftChecks.specId, specId))
    .orderBy(desc(schema.driftChecks.createdAt), desc(schema.driftChecks.id))
    .limit(1)
    .all()[0];
  return row === undefined ? null : toRow(row);
}

const LABEL: Record<DriftStatus, string> = {
  fresh: 'still true',
  at_risk: 'at risk',
  stale: '**stale**',
};

/** Reports as Markdown, for the console and the CI job summary. */
export function renderDrift(reports: readonly DriftReport[]): string {
  const stale = reports.filter((r) => r.status === 'stale').length;
  const lines = [
    `## AgentForge drift watch: ${stale === 0 ? 'every spec still holds' : `${String(stale)} stale`}`,
    '',
    '| Spec | Verdict | Checked |',
    '| --- | --- | --- |',
    ...reports.map(
      (r) =>
        `| ${r.spec_title.split('|').join('\\|')} (\`${r.spec_id}\`) | ${LABEL[r.status]} | ${String(r.checked.tests)} tests${r.tests_run ? ' run' : ''}, ${String(r.checked.citations)} citations at \`${r.commit.slice(0, 12)}\` |`,
    ),
  ];
  for (const r of reports) {
    if (r.findings.length === 0) continue;
    lines.push(
      '',
      `**${r.spec_title}**`,
      '',
      ...r.findings.slice(0, 12).map((f) => `- ${f.file}: ${f.detail}`),
    );
  }
  return `${lines.join('\n')}\n`;
}
