'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type { GetSpecGateResponse } from '@agentforge/contract';
import { fetchGate } from '@/components/workspace/gate-fetch';
import { explainError, type ErrorExplanation } from '@/components/workspace/explain-error';

/**
 * The gate record, kept current while implementation is under way.
 *
 * It starts from the copy the server rendered (built by the same read model the route
 * serves, and parsed with the same schema), so the panel is never empty on arrival. While
 * Claude Code is working — `live` — it asks the route again every few seconds, because a
 * task's completion is recorded over MCP and nothing on this page would otherwise hear of
 * it. Polling stops when the tab is hidden: a background tab checking every five seconds
 * all afternoon is a cost with nobody to see the result.
 *
 * A failed refresh keeps the last good record on screen and says so, rather than blanking
 * the verdicts — the old record is still true about the runs it shows.
 */

const POLL_MS = 5000;

export interface GateState {
  readonly gate: GetSpecGateResponse;
  readonly error: ErrorExplanation | null;
  readonly refreshing: boolean;
  readonly refresh: () => void;
}

export function useGate(initial: GetSpecGateResponse, live: boolean): GateState {
  const [gate, setGate] = useState(initial);
  const [error, setError] = useState<ErrorExplanation | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const inFlight = useRef(false);

  // A server re-render (after a state change) hands a newer record down; take it.
  useEffect(() => {
    setGate(initial);
  }, [initial]);

  const load = useCallback(async (): Promise<void> => {
    if (inFlight.current) return;
    inFlight.current = true;
    setRefreshing(true);
    try {
      setGate(await fetchGate(initial.spec_id));
      setError(null);
    } catch (caught) {
      setError(explainError(caught, 'The gate record could not be refreshed. Nothing changed.'));
    } finally {
      inFlight.current = false;
      setRefreshing(false);
    }
  }, [initial.spec_id]);

  useEffect(() => {
    if (!live) return undefined;

    const tick = (): void => {
      if (document.visibilityState === 'visible') void load();
    };
    const timer = window.setInterval(tick, POLL_MS);
    document.addEventListener('visibilitychange', tick);

    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', tick);
    };
  }, [live, load]);

  return {
    gate,
    error,
    refreshing,
    refresh: () => {
      void load();
    },
  };
}
