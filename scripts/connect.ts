/**
 * CLI: set a repository up once so `claude` there starts AgentForge by itself.
 *
 *   npm run connect -- <path-to-repo> [--spec spec_...] [--test "npm test"]
 *                      [--test-files "npx vitest run {files}"] [--strict]
 *                      [--agent claude,cursor,copilot,codex,gemini | --agent all]
 *   npm run connect -- <path-to-repo> --remove
 *
 * Writes .sdd/config.json, .sdd/current-spec, .mcp.json, .claude/settings.local.json and
 * the /sdd-implement skill into the repository, merged with whatever is there, and keeps
 * them out of commits through .git/info/exclude. See packages/plugin/src/connect.ts.
 */
import { resolve } from 'node:path';
import { createDb, resolveDbPath } from '../packages/db/src/index.ts';
import { getSpec } from '../packages/orchestrator/src/index.ts';
import {
  AGENTS,
  connectRepository,
  disconnectRepository,
  type Agent,
} from '../packages/plugin/src/connect.ts';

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

const VALUE_FLAGS = new Set(['--spec', '--test', '--test-files', '--agent']);
const target = args.find((a, i) => !a.startsWith('--') && !VALUE_FLAGS.has(args[i - 1] ?? ''));

if (target === undefined) {
  console.error(
    'usage: npm run connect -- <path-to-repo> [--spec spec_...] [--test "<command>"] ' +
      '[--test-files "<command with {files}>"] [--strict] [--agent <list>|all] | --remove',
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

const agentFlag = flag('--agent') ?? 'claude';
const agents: Agent[] =
  agentFlag === 'all'
    ? [...AGENTS]
    : (agentFlag
        .split(',')
        .map((a) => a.trim())
        .filter((a) => a.length > 0) as Agent[]);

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
    agents,
  }),
);

console.log(`Connected ${result.repo} to AgentForge (database ${dbPath})`);
for (const file of result.written) console.log(`  wrote ${file}`);
for (const file of result.skipped) console.log(`  left alone ${file}`);
for (const note of result.notes) console.log(`  ${note}`);
console.log('');
const START: Record<Agent, string> = {
  claude: 'Claude Code: run `claude` here. The server and the edit hook start by themselves.',
  cursor:
    'Cursor: open this folder. The server is in .cursor/mcp.json, the hook in .cursor/hooks.json.',
  copilot:
    'Copilot: the CLI and VS Code read .mcp.json and .github/hooks/. The cloud agent reads only committed hooks.',
  codex: 'Codex: trust this folder, run `codex`, and approve the hook once with /hooks.',
  gemini:
    'Gemini CLI: run `gemini` here. The server and the BeforeTool hook are in .gemini/settings.json.',
};
for (const agent of agents) console.log(START[agent]);
if (specId === undefined) {
  console.log('No spec pinned yet: re-run with --spec <id>, or write the id to .sdd/current-spec.');
}
