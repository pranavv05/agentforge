import { GetSpecGateResponseSchema } from '@agentforge/contract';
import { getDb } from '@agentforge/db';
import { getSpecGate } from '@agentforge/orchestrator';
import { handle } from '@/lib/handler';

/**
 * `GET /api/specs/:id/gate` — what the code decided about this spec: the six-stage strip
 * with who approved each stage, and every test-gate run per task with its scope report and
 * fail-before proof. Built from the append-only records that made the decisions.
 */
export function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  return handle(request, async () => {
    const { id } = await params;
    return GetSpecGateResponseSchema.parse(getSpecGate(getDb(), id));
  });
}
