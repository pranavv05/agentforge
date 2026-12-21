import type { Metadata } from 'next';
import { getDb } from '@agentforge/db';
import { awaitsHuman, getOverview, listSpecs } from '@agentforge/orchestrator';
import { Overview } from '@/components/workspace/overview';
import NewThreadPage from './new/page';

export const metadata: Metadata = {
  title: 'Overview',
};

/** The home answers from the database on every request, never from a build-time render. */
export const dynamic = 'force-dynamic';

/** How many specs the home lists; the rail keeps the full history. */
const LISTED = 50;

/**
 * The workspace home.
 *
 * With no specs yet there is nothing to count, so a first-time user gets the new-spec
 * screen and its three-step explainer instead of a page of zeros. From the first spec on,
 * the home is the overview: what waits on you, what the gate refused, who signed off.
 */
export default function WorkspaceHome() {
  const db = getDb();
  const overview = getOverview(db);
  if (overview.specs.total === 0) return <NewThreadPage />;

  const specs = listSpecs(db, { status: null, mode: null, limit: LISTED, offset: 0 }).specs.map(
    (spec) => ({
      id: spec.id,
      title: spec.title,
      status: spec.status,
      mode: spec.mode,
      awaiting: awaitsHuman(spec.status),
    }),
  );

  return (
    <main id="main" tabIndex={-1} className="stage ovStage">
      <Overview overview={overview} specs={specs} />
    </main>
  );
}
