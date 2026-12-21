import { timingSafeEqual } from 'node:crypto';
import { isAbsolute, resolve } from 'node:path';

/**
 * The remote MCP endpoint's access rules, kept out of the route so they can be tested on
 * their own.
 *
 * The endpoint serves the same tools as the stdio server, so an agent on any machine can
 * reach a spec by URL. That makes it a door into the orchestrator, and it is closed by
 * default:
 *
 * - **Off unless configured.** With no `SDD_MCP_TOKEN` the endpoint answers 503 and does
 *   nothing. A token shorter than 32 characters counts as no token.
 * - **Bearer token, compared in constant time.** Wrong or missing is 401.
 * - **One spec per session**, named in `X-SDD-Spec`, so a client cannot wander.
 * - **The test gate runs only in an allow-listed repository.** `complete_task` executes
 *   the configured test command, and over HTTP the caller names the directory. A caller
 *   who could name any directory could run whatever that directory's test script says, so
 *   `X-SDD-Repo` is honoured only when it is listed in `SDD_MCP_REPOS`. Otherwise the
 *   session has no repository: reading, claiming and releasing work; completing does not.
 */

export const MIN_TOKEN_LENGTH = 32;

export type RemoteAccess =
  | { readonly ok: true; readonly specId: string; readonly repo: string | null }
  | { readonly ok: false; readonly status: 401 | 400 | 503; readonly message: string };

function tokenMatches(given: string, expected: string): boolean {
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** The allow-listed repositories, resolved to absolute paths. */
export function allowedRepos(raw: string | undefined): readonly string[] {
  if (raw === undefined) return [];
  return raw
    .split(',')
    .map((p) => p.trim())
    .filter((p) => p.length > 0 && isAbsolute(p))
    .map((p) => resolve(p));
}

export function checkRemoteAccess(
  headers: Headers,
  env: Readonly<Record<string, string | undefined>> = process.env,
): RemoteAccess {
  const expected = env['SDD_MCP_TOKEN']?.trim() ?? '';
  if (expected.length < MIN_TOKEN_LENGTH) {
    return {
      ok: false,
      status: 503,
      message:
        `remote MCP is off: set SDD_MCP_TOKEN to a secret of at least ${String(MIN_TOKEN_LENGTH)} ` +
        'characters to turn it on',
    };
  }

  const auth = headers.get('authorization') ?? '';
  const match = /^Bearer\s+(.+)$/i.exec(auth.trim());
  if (match?.[1] === undefined || !tokenMatches(match[1].trim(), expected)) {
    return { ok: false, status: 401, message: 'a valid bearer token is required' };
  }

  const specId = headers.get('x-sdd-spec')?.trim() ?? '';
  if (!/^spec_[0-9a-z]{8,}$/.test(specId)) {
    return { ok: false, status: 400, message: 'name the spec in the X-SDD-Spec header (spec_...)' };
  }

  const asked = headers.get('x-sdd-repo')?.trim();
  const repo =
    asked !== undefined &&
    isAbsolute(asked) &&
    allowedRepos(env['SDD_MCP_REPOS']).includes(resolve(asked))
      ? resolve(asked)
      : null;

  return { ok: true, specId, repo };
}
