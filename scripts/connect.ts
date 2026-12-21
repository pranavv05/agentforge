/**
 * CLI: set a repository up once so `claude` there starts AgentForge by itself.
 *
 *   npm run connect -- <path-to-repo> [--spec spec_...] [--test "npm test"]
 *                      [--test-files "npx vitest run {files}"] [--strict]
 *   npm run connect -- <path-to-repo> --remove
 *
 * Writes .sdd/config.json, .sdd/current-spec, .mcp.json, .claude/settings.local.json and
 * the /sdd-implement skill into the repository, merged with whatever is there, and keeps
 * them out of commits through .git/info/exclude. See packages/plugin/src/connect.ts.
 */
import { resolve } from 'node:path';
import { createDb, resolveDbPath } from '../packages/db/src/index.ts';
import { getSpec } from '../packages/orchestrator/src/index.ts';
import { connectRepository, disconnectRepository } from '../packages/plugin/src/connect.ts';

const args = process.argv.slice(2);

function flag(name: string): string | undefined {
  const i = args.indexOf(name);
  if (i === -1) return undefined;
  const value = args[i + 1];
  if (value === undefined || value.startsWith('--')) {
    console.error(`${name} needs a value`);
    process.exit(1);
  }
  return value;
}

const VALUE_FLAGS = new Set(['--spec', '--test', '--test-files']);
const target = args.find((a, i) => !a.startsWith('--') && !VALUE_FLAGS.has(args[i - 1] ?? ''));

if (target === undefined) {
  console.error(
    'usage: npm run connect -- <path-to-repo> [--spec spec_...] [--test "<command>"] ' +
      '[--test-files "<command with {files}>"] [--strict] | --remove',
  );
  process.exit(1);
}

const repo = resolve(target);

/**
 * A wrong path or a folder that is not a git repository is a typing mistake, not a crash:
 * print the one line that says what to fix, not a Node stack trace.
 */
function attempt<T>(step: () => T): T {
  try {
    return step();
  } catch (error) {
    console.error(`connect: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }
}

if (args.includes('--remove')) {
  const result = attempt(() => disconnectRepository(repo));
  console.log(`Disconnected ${result.repo}`);
  for (const file of result.written) console.log(`  removed AgentForge from ${file}`);
  for (const note of result.notes) console.log(`  ${note}`);
  process.exit(0);
}

const dbPath = resolveDbPath();
// Opening through createDb applies the migrations, so the database a session will read
// exists and is current before the first session starts.
const db = createDb(dbPath);

const specId = flag('--spec');
if (specId !== undefined && getSpec(db, specId) === undefined) {
  console.error(`no spec ${specId} in ${dbPath}`);
  process.exit(1);
}
db.$client.close();

const testCommand = flag('--test');
const testFileCommand = flag('--test-files');
const result = attempt(() =>
  connectRepository({
    repo,
    dbPath,
    ...(specId === undefined ? {} : { specId }),
    ...(testCommand === undefined ? {} : { testCommand }),
    ...(testFileCommand === undefined ? {} : { testFileCommand }),
    ...(args.includes('--strict') ? { scopeMode: 'strict' as const } : {}),
  }),
);

console.log(`Connected ${result.repo} to AgentForge (database ${dbPath})`);
for (const file of result.written) console.log(`  wrote ${file}`);
for (const file of result.skipped) console.log(`  left alone ${file}`);
for (const note of result.notes) console.log(`  ${note}`);
console.log('');
console.log(`Now run \`claude\` in ${result.repo}. The agentforge-sdd server and the edit hook`);
console.log('start by themselves; no exports and no --plugin-dir.');
if (specId === undefined) {
  console.log('No spec pinned yet: re-run with --spec <id>, or write the id to .sdd/current-spec.');
}
