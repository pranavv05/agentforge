import type { ComplianceCoverage, ComplianceTrace } from '@agentforge/contract';
import { splitTestRef } from '@/components/workspace/gate-model';
import {
  SEVERITY_WORD,
  TRACE_COLUMNS,
  coverageHeadline,
  groupByRule,
  percent,
  severityVerdict,
  traceState,
  type TraceColumn,
} from '@/components/workspace/trace-model';
import { VerdictGlyph } from '@/components/workspace/verdict-glyph';

/**
 * The trace matrix: each applicable compliance rule followed as far as this spec takes it.
 *
 * Rows are rules (one row per acceptance criterion a rule produced), columns are the links
 * in the chain. A missing link is a grey "Not covered" cell, never red: a gap means the
 * chain has not reached that far yet, not that a check refused something. See
 * `trace-model.ts` for what may be coloured and why.
 */

function Cell({ trace, column }: { trace: ComplianceTrace; column: TraceColumn }) {
  const value = trace[column];

  if (value === null) {
    return (
      <td className="tmx__cell tmx__cell--gap">
        <span className="tmx__gap">Not covered</span>
      </td>
    );
  }

  if (column === 'test_ref') {
    const { file, name } = splitTestRef(value);
    return (
      <td className="tmx__cell tmx__cell--test">
        <span className="tmx__pass">
          <VerdictGlyph verdict="pass" size={13} />
          <span className="visually-hidden">Passed the gate: </span>
          <code className="tmx__file" title={value}>
            {file}
          </code>
        </span>
        {name !== null && <span className="tmx__name">{name}</span>}
      </td>
    );
  }

  return (
    <td className="tmx__cell">
      <code className="tmx__id">{value}</code>
    </td>
  );
}

export function TraceView({
  coverage,
  ruleTitles = new Map(),
}: {
  coverage: ComplianceCoverage;
  /** Rule titles from the installed pack, when it could be read. */
  ruleTitles?: ReadonlyMap<string, string>;
}) {
  const state = traceState(coverage);
  const groups = groupByRule(coverage.traces);

  return (
    <div className="tracev">
      <header className="record__intro">
        <p className="record__eyebrow">Trace matrix · pack {coverage.pack_version}</p>
        <h2 className="record__title">{coverageHeadline(coverage)}.</h2>
        <p className="record__lede">
          Each compliance rule that applies, followed from requirement to test. A test appears only
          once it passed the gate at a recorded commit. A gap is shown as not covered, not as a
          failure.
        </p>
      </header>

      {state === 'traced' && (
        <dl className="figures">
          <div className="figure figure--lead">
            <dt>Coverage</dt>
            <dd className="tabular">{percent(coverage.coverage_rate)}</dd>
          </div>
          <div className="figure">
            <dt>Rules</dt>
            <dd className="tabular">{coverage.applicable_rules}</dd>
          </div>
          <div className="figure">
            <dt>To a requirement</dt>
            <dd className="tabular">{coverage.traced_to_requirement}</dd>
          </div>
          <div className="figure">
            <dt>To a task</dt>
            <dd className="tabular">{coverage.traced_to_task}</dd>
          </div>
          <div className="figure">
            <dt>To a passing test</dt>
            <dd className="tabular">{coverage.traced_to_test}</dd>
          </div>
        </dl>
      )}

      {coverage.violations.length > 0 && (
        <section className="viol" aria-labelledby="viol-h">
          <h3 className="gsub__title" id="viol-h">
            Superseded terms found
            <span className="gsub__count">{coverage.violations.length}</span>
          </h3>
          <ul className="viol__list">
            {coverage.violations.map((violation) => {
              const verdict = severityVerdict(violation.severity);
              return (
                <li
                  className={`viol__item viol__item--${verdict}`}
                  key={`${violation.rule_key}-${violation.location}-${violation.matched_text}`}
                >
                  <VerdictGlyph verdict={verdict} size={14} />
                  <div className="viol__body">
                    <p className="viol__line">
                      <span className="viol__sev">{SEVERITY_WORD[violation.severity]}</span>
                      <code>{violation.rule_key}</code>
                      <span className="viol__where">{violation.location}</span>
                    </p>
                    <p className="viol__text">
                      “{violation.matched_text}” → {violation.replacement}
                    </p>
                    <p className="viol__why">{violation.explanation}</p>
                  </div>
                </li>
              );
            })}
          </ul>
        </section>
      )}

      {state === 'traced' && groups.length > 0 && (
        <div
          className="tmx__scroll"
          role="region"
          aria-label="Traceability matrix"
          // Wider than the pane on a small screen; a scrollable region has to be reachable
          // by keyboard.
          tabIndex={0}
        >
          <table className="tmx">
            <thead>
              <tr>
                <th scope="col">Rule</th>
                {TRACE_COLUMNS.map((column) => (
                  <th scope="col" key={column.key}>
                    {column.label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {groups.map((group) =>
                group.rows.map((trace, index) => (
                  <tr
                    className={index === 0 ? 'tmx__row tmx__row--first' : 'tmx__row'}
                    key={`${group.ruleKey}-${String(index)}`}
                  >
                    {index === 0 && (
                      <th scope="rowgroup" rowSpan={group.rows.length} className="tmx__rule">
                        <code className="tmx__key">{group.ruleKey}</code>
                        {ruleTitles.has(group.ruleKey) && (
                          <span className="tmx__title">{ruleTitles.get(group.ruleKey)}</span>
                        )}
                      </th>
                    )}
                    {TRACE_COLUMNS.map((column) => (
                      <Cell trace={trace} column={column.key} key={column.key} />
                    ))}
                  </tr>
                )),
              )}
            </tbody>
          </table>
        </div>
      )}

      {state !== 'traced' && <p className="record__empty">{coverageHeadline(coverage)}.</p>}
    </div>
  );
}
