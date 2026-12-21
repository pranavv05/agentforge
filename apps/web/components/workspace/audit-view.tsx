import type { AuditEntry } from '@agentforge/contract';
import {
  ACTOR_LABEL,
  approvalsHeadline,
  entryVerdict,
  formatAuditTime,
  isApproval,
  summariseAudit,
} from '@/components/workspace/audit-model';
import { verdictWord } from '@/components/workspace/gate-model';
import { VerdictGlyph } from '@/components/workspace/verdict-glyph';

/**
 * The audit log as a timeline: every state change this spec has been through, oldest
 * first, with who made it, what kind of actor they were, why, and the correlation id that
 * joins it to the server's logs.
 *
 * The sentence at the top is computed from these entries (see `audit-model.ts`), and the
 * second sentence is the database's guarantee, not this page's: the log's triggers refuse
 * an UPDATE outright, and a DELETE while the spec exists.
 */
export function AuditView({ entries }: { entries: readonly AuditEntry[] }) {
  const summary = summariseAudit(entries);

  return (
    <div className="audit">
      <header className="record__intro">
        <p className="record__eyebrow">Audit log</p>
        <h2 className="record__title">{approvalsHeadline(summary)}.</h2>
        <p className="record__lede">
          Every state change recorded; the log refuses edits. Each entry below is a row in an
          append-only table, in the order it was written.
        </p>
      </header>

      <dl className="figures">
        <div className="figure">
          <dt>Entries</dt>
          <dd className="tabular">{summary.entries}</dd>
        </div>
        <div className="figure">
          <dt>By people</dt>
          <dd className="tabular">{summary.byActor.human}</dd>
        </div>
        <div className="figure">
          <dt>By agents</dt>
          <dd className="tabular">{summary.byActor.agent}</dd>
        </div>
        <div className="figure">
          <dt>By the orchestrator</dt>
          <dd className="tabular">{summary.byActor.orchestrator + summary.byActor.system}</dd>
        </div>
      </dl>

      {entries.length === 0 ? (
        <p className="record__empty">Nothing recorded yet.</p>
      ) : (
        <ol className="tl" aria-label="Audit entries, oldest first">
          {entries.map((entry, index) => {
            const verdict = entryVerdict(entry);
            return (
              <li className={`tl__item tl__item--${verdict}`} key={entry.id}>
                <span className="tl__node" aria-hidden="true">
                  {verdict === 'none' ? (
                    <span className={`tl__dot tl__dot--${entry.actor_type}`} />
                  ) : (
                    <VerdictGlyph verdict={verdict} size={14} />
                  )}
                </span>

                <div className="tl__body">
                  <p className="tl__line">
                    <span className="tl__seq tabular">{String(index + 1).padStart(2, '0')}</span>
                    {entry.from_state !== null && (
                      <>
                        <code className="tl__state">{entry.from_state}</code>
                        <span className="tl__arrow" aria-hidden="true">
                          →
                        </span>
                        <span className="visually-hidden"> to </span>
                      </>
                    )}
                    <code className="tl__state tl__state--to">{entry.to_state}</code>
                    {verdict !== 'none' && (
                      <span className="visually-hidden">
                        {' '}
                        ({isApproval(entry) ? 'approval' : verdictWord(verdict)})
                      </span>
                    )}
                    <span className={`actor actor--${entry.actor_type}`}>
                      {ACTOR_LABEL[entry.actor_type]}
                    </span>
                  </p>

                  {entry.reason !== null && entry.reason.length > 0 && (
                    <p className="tl__reason">{entry.reason}</p>
                  )}

                  <p className="tl__meta">
                    <span className="tl__actor">{entry.actor}</span>
                    <time dateTime={entry.created_at}>{formatAuditTime(entry.created_at)}</time>
                    <code className="tl__corr" title="Correlation id">
                      {entry.correlation_id}
                    </code>
                  </p>
                </div>
              </li>
            );
          })}
        </ol>
      )}
    </div>
  );
}
