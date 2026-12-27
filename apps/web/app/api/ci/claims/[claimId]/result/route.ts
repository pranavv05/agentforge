import { CiResultRequestSchema, CiResultResponseSchema } from '@agentforge/contract';
import { getDb } from '@agentforge/db';
import { resolveCiClaim } from '@agentforge/orchestrator';
import { ciCaller } from '@/lib/github-oidc';
import { handle, parseBody } from '@/lib/handler';

/**
 * `POST /api/ci/claims/:claimId/result` — the runner's verdict on one claim.
 *
 * Accepted only from CI in the repository the spec is linked to. The verdict goes through
 * the same completion code as a local gate run and is recorded either way.
 */
export function POST(
  request: Request,
  { params }: { params: Promise<{ claimId: string }> },
): Promise<Response> {
  return handle(
    request,
    async ({ correlationId, log }) => {
      const caller = await ciCaller(request);
      const { claimId } = await params;
      const body = await parseBody(request, CiResultRequestSchema);
      const result = resolveCiClaim(getDb(), {
        claimId,
        repo: caller.repository,
        correlationId,
        run: {
          commit: body.commit,
          command: `${body.command} (GitHub Actions, ${caller.repository}${caller.runId === null ? '' : ` run ${caller.runId}`})`,
          exitCode: body.exit_code,
          passed: body.passed,
          outputTail: body.output_tail,
          durationMs: body.duration_ms,
          scope: body.scope,
          proof: body.proof,
          secrets: body.secrets,
        },
      });
      log.info(
        { claim_id: claimId, repository: caller.repository, status: result.status },
        'CI result applied',
      );
      return CiResultResponseSchema.parse({
        status: result.status,
        reason: result.reason,
        spec_completed: result.specCompleted,
      });
    },
    { allowAnonymous: true },
  );
}
