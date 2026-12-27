import { ListCiClaimsResponseSchema } from '@agentforge/contract';
import { getDb } from '@agentforge/db';
import { pendingCiClaims } from '@agentforge/orchestrator';
import { ciCaller } from '@/lib/github-oidc';
import { handle } from '@/lib/handler';

/**
 * `GET /api/ci/claims` — the completions waiting for this repository's CI.
 *
 * No session: the caller is a GitHub Actions job, proven by its OIDC token, and it sees
 * only claims for specs linked to the repository the token names.
 */
export function GET(request: Request): Promise<Response> {
  return handle(
    request,
    async () => {
      const caller = await ciCaller(request);
      return ListCiClaimsResponseSchema.parse({
        repository: caller.repository,
        claims: pendingCiClaims(getDb(), caller.repository),
      });
    },
    { allowAnonymous: true },
  );
}
