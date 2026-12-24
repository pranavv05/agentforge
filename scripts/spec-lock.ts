/**
 * Exports an approved spec as a signed lock, into the repository it governs.
 *
 *   npm run spec:lock -- <spec id> [--repo <dir>] [--as <email>] [--allow 'src/**,package.json']
 *
 * `--allow` names paths a PR may change beyond the files the tasks cite, as globs. A
 * greenfield spec's tasks cite nothing, so without it strict scope accepts new files only.
 *
 * Writes `.agentforge/specs/<id>.lock.json` and `.agentforge/signing-key.pub`. Commit both
 * with the work; the spec check in CI verifies a pull request against them. Refused unless
 * requirements, design and tasks are each approved at their current version.
 *
 * The signing key is created on first use next to the database (or at SDD_LOCK_KEY_PATH)
 * with mode 0600. It never leaves this machine; only the public key is written out.
 */
import { resolve } from 'node:path';
import { createDb } from '@agentforge/db';
import {
  buildSpecLock,
  defaultSigningKeyPath,
  loadOrCreateSigner,
  requireSpecById,
  writeSpecLockFiles,
} from '@agentforge/orchestrator';

const args = process.argv.slice(2);

function flag(name: string): string | undefined {
  const at = args.indexOf(`--${name}`);
  if (at === -1) return undefined;
  const value = args[at + 1];
  args.splice(at, value === undefined ? 1 : 2);
  return value;
}

const repoFlag = flag('repo');
const allow = (flag('allow') ?? '')
  .split(',')
  .map((g) => g.trim())
  .filter((g) => g.length > 0);
const actor = flag('as') ?? process.env['USER'] ?? 'agentforge-cli';
const [specId] = args.filter((a) => !a.startsWith('--'));

if (specId === undefined) {
  console.error(
    "usage: npm run spec:lock -- <spec id> [--repo <dir>] [--as <email>] [--allow 'src/**']",
  );
  process.exit(2);
}

try {
  const db = createDb();
  const spec = requireSpecById(db, specId);
  const repoDir = repoFlag !== undefined ? resolve(repoFlag) : spec.repoPath;
  if (repoDir === null) {
    console.error(`spec ${specId} is greenfield and has no repository; pass --repo <dir>`);
    process.exit(2);
  }
  const keyPath = defaultSigningKeyPath();
  const signer = loadOrCreateSigner(keyPath);
  const lock = buildSpecLock(db, specId, { signer, actor, allow });
  const written = writeSpecLockFiles(repoDir, lock, signer);

  console.log(`spec lock for ${specId} (${spec.title})`);
  for (const path of written) console.log(`  wrote ${path}`);
  console.log(`  signed by key ${signer.keyId} (private key stays at ${keyPath})`);
  console.log(`  ${String(lock.tests.length)} criteria carry a gate-passed test`);
  if (lock.scope.allow.length > 0) console.log(`  also allows: ${lock.scope.allow.join(', ')}`);
  console.log(`\nPin the key in CI: set the trusted-key input to ${signer.keyId}`);
  console.log('\nCommit both files. The spec check verifies pull requests against them.');
} catch (error) {
  console.error(`spec:lock: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}
