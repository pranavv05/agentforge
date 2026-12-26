import { getDb } from '@agentforge/db';
import { latestDriftCheck, requireSpecById } from '@agentforge/orchestrator';
import { handle } from '@/lib/handler';

/**
 * `GET /api/specs/:id/drift` — the latest drift check: whether the approved spec still
 * holds against the code, at which commit, and what changed. `{ drift: null }` when no
 * check has run yet. Checks are run by `npm run spec:drift`, which records them.
 */
export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  const { id } = await params;
  return await handle(request, () => {
    const db = getDb();
    requireSpecById(db, id);
    return { drift: latestDriftCheck(db, id) };
  });
}
