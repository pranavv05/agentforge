'use client';

import Link from 'next/link';
import type { GetSpecGateResponse } from '@agentforge/contract';
import { ConnectPanel } from '@/components/workspace/connect-panel';
import { ErrorNote } from '@/components/workspace/error-note';
import { GateView } from '@/components/workspace/gate-view';
import { useGate } from '@/components/workspace/use-gate';

/**
 * The gate record, in the document pane's place.
 *
 * It sits where a document would, rather than on a page of its own, so the conversation
 * that led to each task stays beside the record of what code decided about it. While
 * implementation is running it follows the route live (see `useGate`), and says when it
 * last could not, instead of quietly showing an old record as current.
 */
export function GatePane({
  specId,
  initial,
  live,
  remote = { enabled: false, origin: 'http://localhost:3000' },
}: {
  specId: string;
  initial: GetSpecGateResponse;
  /** True while Claude Code may be completing tasks, so the record can change by itself. */
  live: boolean;
  /** Whether /api/mcp is switched on, and the origin to show in its command. */
  remote?: { enabled: boolean; origin: string };
}) {
  const { gate, error, refreshing, refresh } = useGate(initial, live);

  return (
    <aside className="pane pane--gate" aria-label="Gate record">
      <header className="pane__head">
        <Link className="pane__back" href={`/workspace/${specId}`}>
          <span aria-hidden="true">←</span> Conversation
        </Link>

        <span className="pane__name">Gate record</span>

        <span className={`pane__live${live ? ' is-on' : ''}`}>
          {live ? 'Following live' : 'Settled'}
        </span>

        <button
          className="pane__refresh"
          type="button"
          onClick={refresh}
          disabled={refreshing}
          aria-busy={refreshing}
        >
          {refreshing ? 'Checking…' : 'Refresh'}
        </button>

        <Link className="pane__close" href={`/workspace/${specId}`} aria-label="Close gate record">
          ✕
        </Link>
      </header>

      {error !== null && <ErrorNote className="pane__error" error={error} onRetry={refresh} />}

      <div className="pane__doc" role="region" aria-label="Gate record detail" tabIndex={0}>
        {live && (
          <ConnectPanel specId={specId} remoteEnabled={remote.enabled} origin={remote.origin} />
        )}
        <GateView tasks={gate.tasks} />
      </div>
    </aside>
  );
}
