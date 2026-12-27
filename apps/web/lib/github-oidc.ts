import { createPublicKey, verify, type JsonWebKey } from 'node:crypto';
import { UnauthenticatedError } from '@agentforge/contract';

/**
 * Proving a request comes from a given repository's GitHub Actions.
 *
 * A workflow with `permissions: id-token: write` can ask GitHub for a short-lived OIDC
 * token naming its repository, commit and workflow, signed with GitHub's key. Checking
 * that signature is how the CI gate knows a result came from that repository's CI and
 * from nowhere else, with no shared secret for anyone to leak or rotate.
 *
 * Checked: the RS256 signature against GitHub's published keys, the issuer, the
 * audience, expiry and not-before (with a minute of clock skew), and that `repository`
 * is present. Nothing else in the token is trusted beyond what is checked here.
 */

export const GITHUB_ISSUER = 'https://token.actions.githubusercontent.com';
const JWKS_URL = `${GITHUB_ISSUER}/.well-known/jwks`;
const SKEW_SECONDS = 60;
const CACHE_MS = 10 * 60 * 1000;

export interface GithubOidcClaims {
  readonly repository: string;
  readonly sha: string | null;
  readonly ref: string | null;
  readonly workflowRef: string | null;
  readonly runId: string | null;
}

type Jwk = JsonWebKey & { kid?: string };
type JwksResolver = () => Promise<readonly Jwk[]>;

let cache: { at: number; keys: readonly Jwk[] } | null = null;

async function githubKeys(): Promise<readonly Jwk[]> {
  if (cache !== null && Date.now() - cache.at < CACHE_MS) return cache.keys;
  const response = await fetch(JWKS_URL, { headers: { accept: 'application/json' } });
  if (!response.ok) throw new Error(`GitHub's OIDC keys answered ${String(response.status)}`);
  const body = (await response.json()) as { keys?: Jwk[] };
  cache = { at: Date.now(), keys: body.keys ?? [] };
  return cache.keys;
}

let resolver: JwksResolver = githubKeys;
let issuer = GITHUB_ISSUER;

/** Tests only: verify against a local key and issuer instead of GitHub's. */
export function useOidcKeysForTests(keys: readonly Jwk[] | null, testIssuer = GITHUB_ISSUER): void {
  resolver = keys === null ? githubKeys : () => Promise.resolve(keys);
  issuer = testIssuer;
}

function part(segment: string | undefined): Record<string, unknown> {
  if (segment === undefined) throw new UnauthenticatedError('the CI token is not a JWT');
  try {
    return JSON.parse(Buffer.from(segment, 'base64url').toString('utf8')) as Record<
      string,
      unknown
    >;
  } catch {
    throw new UnauthenticatedError('the CI token is not a JWT');
  }
}

const str = (v: unknown): string | null => (typeof v === 'string' && v.length > 0 ? v : null);

export async function verifyGithubOidc(token: string, audience: string): Promise<GithubOidcClaims> {
  const [h, p, s] = token.split('.');
  const header = part(h);
  const payload = part(p);
  if (header['alg'] !== 'RS256' || s === undefined) {
    throw new UnauthenticatedError('the CI token must be an RS256-signed JWT');
  }

  const keys = await resolver();
  const jwk = keys.find((k) => k.kid === header['kid']);
  if (jwk === undefined) {
    throw new UnauthenticatedError('the CI token was signed with an unknown key');
  }

  const ok = verify(
    'RSA-SHA256',
    Buffer.from(`${h ?? ''}.${p ?? ''}`),
    createPublicKey({ key: jwk, format: 'jwk' }),
    Buffer.from(s, 'base64url'),
  );
  if (!ok) throw new UnauthenticatedError('the CI token signature does not verify');

  if (payload['iss'] !== issuer) {
    throw new UnauthenticatedError('the CI token is not from GitHub Actions');
  }
  const aud = payload['aud'];
  if (!(aud === audience || (Array.isArray(aud) && aud.includes(audience)))) {
    throw new UnauthenticatedError(`the CI token's audience must be "${audience}"`);
  }
  const now = Math.floor(Date.now() / 1000);
  if (typeof payload['exp'] !== 'number' || payload['exp'] + SKEW_SECONDS < now) {
    throw new UnauthenticatedError('the CI token has expired');
  }
  if (typeof payload['nbf'] === 'number' && payload['nbf'] - SKEW_SECONDS > now) {
    throw new UnauthenticatedError('the CI token is not valid yet');
  }
  const repository = str(payload['repository']);
  if (repository === null) throw new UnauthenticatedError('the CI token names no repository');

  return {
    repository,
    sha: str(payload['sha']),
    ref: str(payload['ref']),
    workflowRef: str(payload['job_workflow_ref']),
    runId: str(payload['run_id']),
  };
}

/** The audience a CI token must carry for this server. */
export function ciAudience(
  env: Readonly<Record<string, string | undefined>> = process.env,
): string {
  const configured = env['SDD_CI_AUDIENCE']?.trim() ?? '';
  return configured.length > 0 ? configured : 'agentforge';
}

/** Reads and verifies the bearer token on a CI request. */
export async function ciCaller(request: Request): Promise<GithubOidcClaims> {
  const match = /^Bearer\s+(\S+)$/i.exec(request.headers.get('authorization')?.trim() ?? '');
  if (match?.[1] === undefined) {
    throw new UnauthenticatedError('send the GitHub Actions OIDC token as a bearer token');
  }
  return await verifyGithubOidc(match[1], ciAudience());
}
