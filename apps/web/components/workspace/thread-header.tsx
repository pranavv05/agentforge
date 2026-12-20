import Link from 'next/link';
import type { ReactNode } from 'react';
import type { SpecMode, SpecState } from '@agentforge/contract';
import { labelFor, toneFor } from '@/components/workspace/status';

/**
 * The thread header.
 *
 * Carries the three numbers that are actually true and actually measured: spend, call
 * count, and the unverified-claim rate when a scan has run. They sit here rather than on
 * a separate page because they change while you watch, and because a tool that argues
 * for measurement should put its own measurements where they are visible.
 *
 * Below them, the stage strip (passed in as children, so this stays a plain layout
 * component), and — once there are tasks — the way into the gate record, labelled with
 * how many tasks code has verified so far. That count is the one number on the screen
 * that no model can move.
 */
export function ThreadHeader({
  title,
  status,
  mode,
  costUsd,
  calls,
  unverifiedRate,
  specId,
  gateTasks,
  gateVerified,
  gateOpen,
  children,
}: {
  title: string;
  status: SpecState;
  mode: SpecMode;
  costUsd: number;
  calls: number;
  unverifiedRate: number | null;
  specId: string;
  gateTasks: number;
  gateVerified: number;
  gateOpen: boolean;
  children?: ReactNode;
}) {
  return (
    <header className="thead">
      <div className="thead__row">
        <div className="thead__main">
          {/* The feature request, which can be a whole sentence. Two lines rather than an
              ellipsis: the title is the only thing on screen that says what this spec is
              for. */}
          <h1 className="thead__title">{title}</h1>

          <div className="thead__chips">
            <span className={`chip chip--${toneFor(status)}`} title={status}>
              <span className="chip__dot" aria-hidden="true" />
              {labelFor(status)}
            </span>
            <span className="chip chip--quiet">
              {mode === 'brownfield' ? 'Existing repo' : 'New code'}
            </span>
          </div>
        </div>

        <div className="thead__side">
          <dl className="thead__stats">
            <div>
              <dt>Spend</dt>
              <dd className="tabular">${costUsd.toFixed(4)}</dd>
            </div>
            <div>
              <dt>Calls</dt>
              <dd className="tabular">{calls}</dd>
            </div>
            {unverifiedRate !== null && (
              <div>
                <dt>Unverified</dt>
                <dd className="tabular">{(unverifiedRate * 100).toFixed(1)}%</dd>
              </div>
            )}
          </dl>

          {gateTasks > 0 && (
            <Link
              className={`gateLink${gateVerified === gateTasks ? ' is-done' : ''}`}
              href={`/workspace/${specId}${gateOpen ? '' : '?doc=gate'}`}
              aria-current={gateOpen ? 'page' : undefined}
            >
              <span className="gateLink__label">Gate</span>
              <span className="gateLink__count tabular">
                {gateVerified}/{gateTasks}
              </span>
              <span className="visually-hidden"> tasks verified by the test gate</span>
            </Link>
          )}
        </div>
      </div>

      {children}
    </header>
  );
}
