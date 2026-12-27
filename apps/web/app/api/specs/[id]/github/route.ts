import { LinkGithubRepoRequestSchema, LinkGithubRepoResponseSchema } from '@agentforge/contract';
import { getDb } from '@agentforge/db';
import { linkGithubRepo } from '@agentforge/orchestrator';
import { handle, parseBody } from '@/lib/handler';
import { presentSpec } from '@/lib/present';

/**
 * `POST /api/specs/:id/github` — link a spec to the GitHub repository whose CI verifies
 * its tasks, or unlink it with `null`. Recorded in the audit log.
 */
export function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  return handle(request, async ({ actor, correlationId }) => {
    const { id } = await params;
    const body = await parseBody(request, LinkGithubRepoRequestSchema);
    const spec = linkGithubRepo(getDb(), {
      specId: id,
      repo: body.github_repo,
      actor,
      correlationId,
    });
    return LinkGithubRepoResponseSchema.parse({ spec: presentSpec(spec) });
  });
}
