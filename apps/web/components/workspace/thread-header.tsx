import Link from 'next/link';
import { GithubLink } from '@/components/workspace/github-link';
import type { ReactNode } from 'react';
import type { SpecMode, SpecState } from '@agentforge/contract';
import { labelFor, toneFor } from '@/components/workspace/status';

/** The evidence bundle's route: everything that decided this spec, with a hash over it. */
export function evidenceHref(specId: string): string {
  return `/api/specs/${encodeURIComponent(specId)}/evidence`;
}

/** The signed spec lock's route, committed so CI can check pull requests against it. */
export function lockHref(specId: string): string {
  return `/api/specs/${encodeURIComponent(specId)}/lock`;
}

/** A lock exists once the tasks are approved: from release for implementation on. */
export function canLock(status: SpecState): boolean {
  return status === 'READY_FOR_IMPLEMENTATION' || status === 'IMPLEMENTING' || status === 'DONE';
}

/** The latest drift check's verdict, as the header shows it. */
export interface DriftBadge {
  readonly status: 'fresh' | 'at_risk' | 'stale';
  readonly commit_sha: string;
  readonly created_at: string;
  readonly findings: readonly { readonly detail: string }[];
}

const DRIFT_CHIP: Record<DriftBadge['status'], { tone: string; label: string }> = {
  fresh: { tone: 'done', label: 'Still true' },
  at_risk: { tone: 'wait', label: 'At risk' },
  stale: { tone: 'fail', label: 'Stale' },
};

/** The chip's hover text: which commit, when, and the first finding. */
export function driftTitle(drift: DriftBadge): string {
  const first = drift.findings[0]?.detail;
  return (
    `Drift watch at ${drift.commit_sha.slice(0, 12)}, ${drift.created_at.slice(0, 10)}` +
    (first === undefined ? ': every test and citation still holds' : `: ${first}`)
  );
}

/** The name the bundle is saved under. */
export function evidenceFile(specId: string): string {
  return `agentforge-evidence-${specId}.json`;
}

function ToolIcon({ name }: { name: 'audit' | 'trace' | 'download' }) {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true" focusable="false">
      {name === 'audit' && (
        <path
          d="M4 3.5h8M4 8h8M4 12.5h5M2 3.5h.01M2 8h.01M2 12.5h.01"
          stroke="currentColor"
          strokeWidth="1.5"
          strokeLinecap="round"
        />
      )}
      {name === 'trace' && (
        <path
          d="M2.5 4h3v3h-3zM10.5 9h3v3h-3zM5.5 5.5H8v5h2.5"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.4"
          strokeLinejoin="round"
        />
      )}
      {name === 'download' && (
        <path
          d="M8 2.5v8M4.8 7.6L8 10.8l3.2-3.2M3 13.5h10"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.5"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      )}
    </svg>
  );
}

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
  view = null,
  drift = null,
  githubRepo = null,
  canWrite = false,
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
  /** The view open in the pane (`?doc=`), so its tool can be marked current. */
  view?: string | null;
  /** The latest drift check, when one has run; shown as a chip beside the state. */
  drift?: DriftBadge | null;
  /** The GitHub repository whose CI verifies the tasks, if linked. */
  githubRepo?: string | null;
  /** Whether the signed-in person may change the link. */
  canWrite?: boolean;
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
            {drift !== null && (
              <span
                className={`chip chip--${DRIFT_CHIP[drift.status].tone}`}
                title={driftTitle(drift)}
              >
                <span className="chip__dot" aria-hidden="true" />
                {DRIFT_CHIP[drift.status].label}
                <span className="visually-hidden">: {driftTitle(drift)}</span>
              </span>
            )}

            {(githubRepo !== null || canWrite) && (
              <GithubLink specId={specId} repo={githubRepo} canEdit={canWrite} />
            )}

            <nav className="thead__tools" aria-label="Record of this spec">
              <Link
                className="tool"
                href={`/workspace/${specId}${view === 'audit' ? '' : '?doc=audit'}`}
                aria-current={view === 'audit' ? 'page' : undefined}
              >
                <ToolIcon name="audit" />
                Audit log
              </Link>
              <Link
                className="tool"
                href={`/workspace/${specId}${view === 'trace' ? '' : '?doc=trace'}`}
                aria-current={view === 'trace' ? 'page' : undefined}
              >
                <ToolIcon name="trace" />
                Trace
              </Link>
              {/* A plain link to the route, so the browser saves the file itself: the bundle
                  carries its own sha256, and nothing in the page touches the bytes. */}
              <a
                className="tool tool--download"
                href={evidenceHref(specId)}
                download={evidenceFile(specId)}
              >
                <ToolIcon name="download" />
                Download evidence
              </a>
              {canLock(status) && (
                <a
                  className="tool tool--download"
                  href={lockHref(specId)}
                  download={`${specId}.lock.json`}
                  title="Commit at .agentforge/specs/ so CI checks pull requests against this spec"
                >
                  <ToolIcon name="download" />
                  Spec lock
                </a>
              )}
            </nav>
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
