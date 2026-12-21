import type { Db } from '@agentforge/db';
import type { SpecState } from '@agentforge/contract';
import type { ThreadItem } from '@/lib/thread';

/**
 * What the browser needs to tell a run that is working from one that has stopped.
 *
 * Nothing in the database says a run is alive, so liveness has to be inferred from two
 * timestamps the system already records: when the spec entered its current state, and
 * when a model call last finished for it. Both are server times. `serverNow` travels with
 * them so the browser can correct for its own clock being wrong — a laptop five minutes
 * fast would otherwise declare every run quiet the moment the page loaded.
 */
export interface RunActivity {
  readonly enteredAt: string | null;
  readonly lastCallAt: string | null;
  readonly serverNow: string;
  /**
   * The spec is in a drafting state only because a person sent the document back, and no
   * model call has finished since. Nothing is running: the decision moves the spec, it
   * does not start the agent. Without this the page showed "Drafting requirements" with a
   * ticking timer for four minutes after every send-back, for a run that never started.
   */
  readonly awaitingRedraft: boolean;
}

/** States a person decides in. Moving out of one into drafting is a send-back. */
const DECISION_STATES: ReadonlySet<SpecState> = new Set([
  'REQ_AWAITING_APPROVAL',
  'DESIGN_AWAITING_APPROVAL',
  'TASKS_GENERATED',
]);

export function runActivity(
  db: Db,
  specId: string,
  status: SpecState,
  items: readonly ThreadItem[],
): RunActivity {
  // The most recent time the spec moved *into* the state it is in now.
  let enteredAt: string | null = null;
  let enteredFrom: SpecState | null = null;
  for (const item of items) {
    if (item.type === 'activity' && item.toState === status) {
      enteredAt = item.at;
      enteredFrom = item.fromState;
    }
  }

  const row = db.$client
    .prepare('SELECT max(created_at) AS at FROM llm_calls WHERE spec_id = ?')
    .get(specId) as { at: string | null } | undefined;

  const lastCallAt = row?.at ?? null;
  const awaitingRedraft =
    enteredAt !== null &&
    enteredFrom !== null &&
    DECISION_STATES.has(enteredFrom) &&
    (lastCallAt === null || lastCallAt < enteredAt);

  return { enteredAt, lastCallAt, serverNow: new Date().toISOString(), awaitingRedraft };
}
