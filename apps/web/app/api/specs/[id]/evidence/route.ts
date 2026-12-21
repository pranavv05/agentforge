import { getDb } from '@agentforge/db';
import { buildEvidenceBundle, evidenceFileName } from '@/lib/evidence-bundle';
import { handle } from '@/lib/handler';

/**
 * `GET /api/specs/:id/evidence` — the spec's receipt as a JSON download.
 *
 * Spec, artifact versions, approvals, the audit trail, tasks and gate verdicts in one
 * file, with a SHA-256 over the canonical JSON so whoever receives it can check that
 * nothing was edited after export.
 */
export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  const { id } = await params;
  const response = await handle(request, () => buildEvidenceBundle(getDb(), id));
  if (response.ok) {
    response.headers.set('Content-Disposition', `attachment; filename="${evidenceFileName(id)}"`);
    response.headers.set('Cache-Control', 'no-store');
  }
  return response;
}
