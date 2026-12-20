import Link from 'next/link';
import type { OverviewResponse, SpecMode, SpecState } from '@agentforge/contract';
import { labelFor, toneFor } from '@/components/workspace/status';
import {
  REFUSAL_ROWS,
  STAGE_NAMES,
  barWidth,
  overviewHeadline,
  percent,
  refusals,
  stageIndex,
  usd,
} from '@/components/workspace/overview-model';

/**
 * The workspace home: what code decided, across every spec.
 *
 * Every figure comes from `GET /api/overview`, which counts the append-only records (the
 * audit log, approvals, gate runs, evidence, model calls) and estimates nothing. The page
 * leads with the one question a reviewer opens it for, whether anything is waiting on
 * them, then the record of what the gate refused, then who signed off.
 *
 * Colour keeps its meaning here too: amber only for "waiting on you", red only for a
 * refusal that happened, green only for tasks the gate verified. A zero is grey.
 */

export interface OverviewSpec {
  readonly id: string;
  readonly title: string;
  readonly status: SpecState;
  readonly mode: SpecMode;
  readonly awaiting: boolean;
}

function StageBar({ status, awaiting }: { status: SpecState; awaiting: boolean }) {
  const at = stageIndex(status);
  return (
    <span className={`sbar${status === 'FAILED' ? ' sbar--failed' : ''}`} aria-hidden="true">
      {STAGE_NAMES.map((name, index) => {
        const n = index + 1;
        const current = awaiting ? 'wait' : 'here';
        const state = status === 'DONE' ? 'done' : n < at ? 'past' : n === at ? current : 'ahead';
        return <span className={`sbar__seg sbar__seg--${state}`} key={name} />;
      })}
    </span>
  );
}

export function Overview({
  overview,
  specs,
}: {
  overview: OverviewResponse;
  specs: readonly OverviewSpec[];
}) {
  const refused = refusals(overview);
  const max = Math.max(...REFUSAL_ROWS.map((row) => overview.gate.refused[row.key]));
  const ordered = [...specs.filter((s) => s.awaiting), ...specs.filter((s) => !s.awaiting)];
  const { tasks, specs: counts, approvals, grounding } = overview;

  return (
    <div className="ov">
      <header className="ov__head">
        <p className="ov__eyebrow">
          <span className="empty__mark" aria-hidden="true" />
          The model proposes. Code decides.
        </p>
        <h1 className="ov__title">{overviewHeadline(overview)}.</h1>
        <p className="ov__lede">
          {counts.total} {counts.total === 1 ? 'spec' : 'specs'}, {overview.audit_entries} audit
          entries. Every number on this page is counted from the append-only record.
        </p>
        <div className="ov__actions">
          <Link className="btn btn--accent" href="/workspace/new">
            New spec
          </Link>
        </div>
      </header>

      <section aria-labelledby="ov-specs">
        <h2 className="visually-hidden" id="ov-specs">
          Specs by stage
        </h2>
        <dl className="tiles">
          <div className={`tile${counts.awaiting_you > 0 ? ' tile--wait' : ''}`}>
            <dt>Waiting on you</dt>
            <dd className="tabular">{counts.awaiting_you}</dd>
          </div>
          <div className="tile">
            <dt>Implementing</dt>
            <dd className="tabular">{counts.implementing}</dd>
          </div>
          <div className="tile">
            <dt>Done</dt>
            <dd className="tabular">{counts.done}</dd>
          </div>
          <div className={`tile${tasks.verified > 0 ? ' tile--pass' : ''}`}>
            <dt>Tasks verified by the gate</dt>
            <dd className="tabular">
              {tasks.verified}
              <span className="tile__of">/{tasks.total}</span>
            </dd>
          </div>
        </dl>
      </section>

      <div className="ov__grid">
        <section className="ovc ov__gate" aria-labelledby="ov-gate">
          <header className="ovc__head">
            <h2 className="ovc__title" id="ov-gate">
              What the gate refused
            </h2>
            <p className="ovc__sub">
              {overview.gate.runs} {overview.gate.runs === 1 ? 'run' : 'runs'} · {refused}{' '}
              {refused === 1 ? 'refusal' : 'refusals'}, by the first check that refused
            </p>
          </header>
          <ul className="refusals">
            {REFUSAL_ROWS.map((row) => {
              const count = overview.gate.refused[row.key];
              return (
                <li className={`refusal${count > 0 ? ' refusal--hit' : ''}`} key={row.key}>
                  <span className="refusal__label">{row.label}</span>
                  <span className="refusal__what">{row.what}</span>
                  <span className="refusal__bar" aria-hidden="true">
                    <span style={{ inlineSize: `${String(barWidth(count, max))}%` }} />
                  </span>
                  <span className="refusal__count tabular">{count}</span>
                </li>
              );
            })}
          </ul>
        </section>

        <section className="ovc" aria-labelledby="ov-sign">
          <header className="ovc__head">
            <h2 className="ovc__title" id="ov-sign">
              Who signed off
            </h2>
            <p className="ovc__sub">Approvals, by the kind of actor that recorded them</p>
          </header>
          <dl className="pair">
            <div className="pair__cell">
              <dt>By people</dt>
              <dd className="tabular">{approvals.human}</dd>
            </div>
            <div className="pair__cell">
              <dt>By anything else</dt>
              <dd className="tabular">{approvals.non_human}</dd>
            </div>
          </dl>
          <p className="ovc__note">
            {approvals.non_human === 0
              ? 'Always zero: the approval schema admits only a human actor, so an agent cannot record one.'
              : 'Not zero: an approval was recorded by something other than a person. The schema should refuse this; treat it as a defect.'}
          </p>
        </section>

        <section className="ovc" aria-labelledby="ov-ground">
          <header className="ovc__head">
            <h2 className="ovc__title" id="ov-ground">
              Claims about code
            </h2>
            <p className="ovc__sub">
              {grounding.claims} {grounding.claims === 1 ? 'claim' : 'claims'} checked against real
              files
            </p>
          </header>
          <p className="ovc__big tabular">
            {grounding.claims === 0 ? '—' : percent(grounding.unverified_rate)}
          </p>
          <p className="ovc__note">
            {grounding.claims === 0
              ? 'No repository has been scanned yet.'
              : `Unverified-claim rate: ${String(grounding.unverified)} of ${String(grounding.claims)} cited a file or line that did not check out.`}
          </p>
        </section>

        <section className="ovc" aria-labelledby="ov-spend">
          <header className="ovc__head">
            <h2 className="ovc__title" id="ov-spend">
              Model spend
            </h2>
            <p className="ovc__sub">Every call recorded with its token counts</p>
          </header>
          <p className="ovc__big tabular">{usd(overview.spend_usd)}</p>
          <p className="ovc__note">Across all specs, from the recorded calls.</p>
        </section>
      </div>

      <section className="ovc" aria-labelledby="ov-list">
        <header className="ovc__head">
          <h2 className="ovc__title" id="ov-list">
            Specs
          </h2>
          <p className="ovc__sub">Waiting on you first, then the rest</p>
        </header>
        {ordered.length === 0 ? (
          <p className="ovc__empty">
            No specs yet. <Link href="/workspace/new">Describe a feature</Link> to start one.
          </p>
        ) : (
          <ul className="slist">
            {ordered.map((spec) => (
              <li key={spec.id}>
                <Link className="slist__row" href={`/workspace/${spec.id}`}>
                  <span className="slist__title">{spec.title}</span>
                  <span className={`slist__state slist__state--${toneFor(spec.status)}`}>
                    {labelFor(spec.status)}
                  </span>
                  <StageBar status={spec.status} awaiting={spec.awaiting} />
                  <span className="slist__mode">
                    {spec.mode === 'brownfield' ? 'Existing repo' : 'New code'}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
