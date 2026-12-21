import { OverviewResponseSchema } from '@agentforge/contract';
import { getDb } from '@agentforge/db';
import { getOverview } from '@agentforge/orchestrator';
import { handle } from '@/lib/handler';

/**
 * `GET /api/overview` — the workspace home in numbers: what waits on you, what the gate
 * refused and why, grounding, spend and the size of the audit record.
 */
export function GET(request: Request): Promise<Response> {
  return handle(request, () => OverviewResponseSchema.parse(getOverview(getDb())));
}
