/**
 * The CI gate, run in a repository's GitHub Actions.
 *
 *   npx tsx scripts/ci-gate.ts --server https://agentforge.example.com \
 *     --test-command "npm test" [--base origin/main] [--scope strict] [--repo .]
 *
 * Asks the AgentForge server which task completions are waiting for this repository,
 * runs the gate on this checkout for the claim whose commit is HEAD (named tests,
 * fail-before proof, scope, secrets), and sends each verdict back. Authenticates with the
 * job's GitHub OIDC token, so the workflow needs `permissions: id-token: write` and no
 * secret. Exits 1 if any claim it checked was refused, so the job shows it.
 *
 * AGENTFORGE_CI_TOKEN, if set, is used instead of asking GitHub for a token (tests).
 */
import { appendFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  CiResultResponseSchema,
  ListCiClaimsResponseSchema,
  type CiResultRequest,
} from '@agentforge/contract';
import { checkCiClaims, defaultFileCommand } from '@agentforge/orchestrator';

const args = process.argv.slice(2);
function flag(name: string): string | undefined {
  const at = args.indexOf(`--${name}`);
  return at === -1 ? undefined : args[at + 1];
}

const server = (flag('server') ?? process.env['AGENTFORGE_URL'] ?? '').replace(/\/+$/, '');
const command = flag('test-command') ?? 'npm test';
const baseRef = process.env['GITHUB_BASE_REF'] ?? '';
const base = flag('base') ?? `origin/${baseRef.length > 0 ? baseRef : 'main'}`;
const scope = flag('scope') === 'strict' ? 'strict' : 'warn';
const repo = resolve(flag('repo') ?? '.');
const audience = flag('audience') ?? 'agentforge';

if (!/^https?:\/\//.test(server)) {
  console.error('ci-gate: pass --server <AgentForge URL> (or set AGENTFORGE_URL)');
  process.exit(2);
}

async function oidcToken(): Promise<string> {
  const given = process.env['AGENTFORGE_CI_TOKEN'];
  if (given !== undefined && given.length > 0) return given;
  const url = process.env['ACTIONS_ID_TOKEN_REQUEST_URL'];
  const bearer = process.env['ACTIONS_ID_TOKEN_REQUEST_TOKEN'];
  if (url === undefined || bearer === undefined) {
    throw new Error('no GitHub OIDC token: give the job `permissions: id-token: write`');
  }
  const response = await fetch(`${url}&audience=${encodeURIComponent(audience)}`, {
    headers: { authorization: `Bearer ${bearer}` },
  });
  if (!response.ok) throw new Error(`GitHub refused an OIDC token (${String(response.status)})`);
  const body = (await response.json()) as { value?: string };
  if (body.value === undefined) throw new Error('GitHub returned no OIDC token');
  return body.value;
}

async function call(path: string, token: string, body?: unknown): Promise<unknown> {
  const response = await fetch(`${server}${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: {
      authorization: `Bearer ${token}`,
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const payload: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const message =
      (payload as { error?: { message?: string } } | null)?.error?.message ?? response.statusText;
    throw new Error(`${path} answered ${String(response.status)}: ${message}`);
  }
  return payload;
}

const lines: string[] = ['### AgentForge CI gate', ''];
let refused = 0;

try {
  const token = await oidcToken();
  const { repository, claims } = ListCiClaimsResponseSchema.parse(
    await call('/api/ci/claims', token),
  );
  if (claims.length === 0) {
    lines.push(`No task completions are waiting for ${repository}.`);
  } else {
    const checks = checkCiClaims(claims, {
      repoDir: repo,
      base,
      command,
      fileCommand: defaultFileCommand(command),
      scopeMode: scope,
    });
    for (const check of checks) {
      const label = `${check.claim.task_key} at ${check.claim.commit.slice(0, 12)}`;
      if (check.outcome === 'skipped') {
        lines.push(`- ${label}: not checked here (${check.reason})`);
        continue;
      }
      const run = check.run;
      const body: CiResultRequest = {
        commit: run.commit,
        command: run.command,
        exit_code: run.exitCode,
        passed: run.passed,
        output_tail: run.outputTail.slice(-20000),
        duration_ms: Math.round(run.durationMs),
        scope: run.scope,
        proof: run.proof,
        secrets: run.secrets === null ? null : [...run.secrets],
      };
      const verdict = CiResultResponseSchema.parse(
        await call(`/api/ci/claims/${encodeURIComponent(check.claim.id)}/result`, token, body),
      );
      if (verdict.status === 'passed') {
        lines.push(`- ${label}: passed${verdict.spec_completed ? '; the spec is done' : ''}`);
      } else {
        refused += 1;
        lines.push(`- ${label}: refused. ${verdict.reason ?? ''}`);
      }
    }
  }
} catch (error) {
  console.error(`ci-gate: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(2);
}

const report = `${lines.join('\n')}\n`;
console.log(report);
const summary = process.env['GITHUB_STEP_SUMMARY'];
if (summary !== undefined && summary !== '') appendFileSync(summary, report);
process.exit(refused > 0 ? 1 : 0);
