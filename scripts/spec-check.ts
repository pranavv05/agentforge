/**
 * Checks a pull request against the approved spec it implements. Runs in CI.
 *
 *   npm run spec:check -- --base origin/main [--repo .] [--head HEAD] [--spec <id>]
 *     [--test-command "npx vitest run"] [--proof] [--scope warn] [--allow-partial]
 *     [--trusted-key <key id>] [--min-approvals 2] [--json report.json]
 *
 * Needs only git and the lock committed under `.agentforge/`: no AgentForge server, no
 * database, no secret. Prints the verdict as Markdown, appends it to the GitHub job
 * summary when GITHUB_STEP_SUMMARY is set, and exits 1 when any check fails.
 */
import { appendFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { checkPullRequest, defaultFileCommand, renderSpecCheck } from '@agentforge/orchestrator';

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

const proof = bool('proof');
const allowPartial = bool('allow-partial');
const base = flag('base');
const repo = resolve(flag('repo') ?? '.');
const head = flag('head');
const specId = flag('spec');
const scope = flag('scope');
const testCommand = flag('test-command');
const jsonOut = flag('json');
const trustedKey = flag('trusted-key') ?? process.env['SDD_TRUSTED_KEY_ID'];
const minApprovalsRaw = flag('min-approvals');
const minApprovals =
  minApprovalsRaw === undefined || minApprovalsRaw.trim() === '' ? 1 : Number(minApprovalsRaw);

if (base === undefined || base.trim() === '') {
  console.error('usage: npm run spec:check -- --base <branch> [--repo .] [--test-command "..."]');
  process.exit(2);
}
if (!Number.isInteger(minApprovals) || minApprovals < 1 || minApprovals > 5) {
  console.error(`--min-approvals must be 1 to 5, received "${String(minApprovalsRaw)}"`);
  process.exit(2);
}
if (scope !== undefined && scope !== 'strict' && scope !== 'warn') {
  console.error(`--scope must be strict or warn, received "${scope}"`);
  process.exit(2);
}

try {
  const report = checkPullRequest({
    repoDir: repo,
    base,
    ...(head === undefined ? {} : { head }),
    ...(specId === undefined || specId.trim() === '' ? {} : { specId }),
    scopeMode: scope === 'warn' ? 'warn' : 'strict',
    allowPartial,
    fileCommand:
      testCommand === undefined || testCommand.trim() === ''
        ? null
        : defaultFileCommand(testCommand),
    proof,
    trustedKeyId: trustedKey ?? null,
    minApprovals,
  });
  const markdown = renderSpecCheck(report);
  console.log(markdown);
  const summary = process.env['GITHUB_STEP_SUMMARY'];
  if (summary !== undefined && summary !== '') appendFileSync(summary, markdown);
  if (jsonOut !== undefined) {
    writeFileSync(resolve(jsonOut), `${JSON.stringify(report, null, 2)}\n`);
  }
  process.exit(report.passed ? 0 : 1);
} catch (error) {
  console.error(`spec:check: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(2);
}
