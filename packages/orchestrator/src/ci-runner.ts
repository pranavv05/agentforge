import { spawnSync } from 'node:child_process';
import { type CiClaim, isAgentForgeError } from '@agentforge/contract';
import { createGitTestGate, type GateRun, type GitTestGateOptions } from './test-gate.ts';

/**
 * The runner's half of the CI gate: check pending claims in a CI checkout.
 *
 * Runs in the repository's own CI, never on the server. For each claim it runs the same
 * gate the local server would: the named tests at the claimed commit, the fail-before
 * proof, the scope report and the secrets scan. The start commit is the one the server
 * recorded when it could read it, and otherwise the merge base with the default branch,
 * computed here from git rather than taken from the agent.
 *
 * A claim is checked only when its commit is the checkout's HEAD: CI runs on a push, so
 * the claim for the pushed commit is checked on that push, and an older claim waits (or is
 * superseded). Nothing is checked out or rewritten here.
 */

export interface CiRunnerOptions {
  readonly repoDir: string;
  /** The branch the work merges into, for the merge base, e.g. `origin/main`. */
  readonly base: string;
  readonly command: string;
  readonly fileCommand?: string;
  readonly scopeMode?: 'warn' | 'strict';
  readonly timeoutMs?: number;
}

export type CiCheck =
  | { readonly claim: CiClaim; readonly outcome: 'ran'; readonly run: GateRun }
  | { readonly claim: CiClaim; readonly outcome: 'skipped'; readonly reason: string };

function git(repoDir: string, args: readonly string[]): string | null {
  const result = spawnSync('git', args, { cwd: repoDir, encoding: 'utf8' });
  return result.status === 0 ? result.stdout.trim() : null;
}

function startCommitFor(
  repoDir: string,
  claim: CiClaim,
  head: string,
  base: string,
): string | null {
  const recorded = claim.start_commit;
  if (
    recorded !== null &&
    git(repoDir, ['cat-file', '-e', `${recorded}^{commit}`]) !== null &&
    spawnSync('git', ['merge-base', '--is-ancestor', recorded, head], { cwd: repoDir }).status === 0
  ) {
    return recorded;
  }
  const mergeBase = git(repoDir, ['merge-base', base, head]);
  return mergeBase !== null && /^[0-9a-f]{40}$/.test(mergeBase) ? mergeBase : null;
}

export function checkCiClaims(claims: readonly CiClaim[], options: CiRunnerOptions): CiCheck[] {
  const head = git(options.repoDir, ['rev-parse', 'HEAD']);
  if (head === null) throw new Error(`${options.repoDir} is not a git checkout`);

  const gateOptions: GitTestGateOptions = {
    repoDir: options.repoDir,
    command: options.command,
    scopeMode: options.scopeMode ?? 'warn',
    proof: true,
    ...(options.fileCommand === undefined ? {} : { fileCommand: options.fileCommand }),
    ...(options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }),
  };
  const gate = createGitTestGate(gateOptions);

  return claims.map((claim): CiCheck => {
    if (!head.startsWith(claim.commit)) {
      return {
        claim,
        outcome: 'skipped',
        reason: `claimed ${claim.commit.slice(0, 12)}, but this run is on ${head.slice(0, 12)}`,
      };
    }
    const startCommit = startCommitFor(options.repoDir, claim, head, options.base);
    if (startCommit === null) {
      return {
        claim,
        outcome: 'skipped',
        reason: `no merge base with ${options.base}; fetch the base branch (fetch-depth: 0)`,
      };
    }
    try {
      const run = gate.verify({
        commit: head,
        tests: claim.tests.map((t) => ({ criterionId: t.criterion_id, testRef: t.test_ref })),
        startCommit,
        citedFiles: claim.cited_files,
        earlierFiles: claim.earlier_files,
      });
      return { claim, outcome: 'ran', run };
    } catch (error) {
      if (!isAgentForgeError(error)) throw error;
      // The request could not be checked at all (a named test file missing, say). That is
      // a failed run, reported as one, so the agent sees why.
      return {
        claim,
        outcome: 'ran',
        run: {
          commit: head,
          command: options.command,
          exitCode: null,
          passed: false,
          outputTail: `could not run the gate: ${error.message}`,
          durationMs: 0,
          scope: null,
          proof: null,
          secrets: null,
        },
      };
    }
  });
}
