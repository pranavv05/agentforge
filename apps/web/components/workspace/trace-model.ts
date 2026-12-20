import type { ComplianceCoverage, ComplianceSeverity, ComplianceTrace } from '@agentforge/contract';
import type { Verdict } from '@/components/workspace/gate-model';

/**
 * The traceability matrix, read for a person.
 *
 * rule → requirement → acceptance criterion → design section → task → test. A column with
 * nothing in it is a gap, and a gap is not a failure: it is grey, "not covered", because no
 * check refused anything, the chain simply has not reached that far. Red appears only where
 * a check did refuse something (a superseded term marked blocking). The test column is
 * filled only from gate runs that passed, so a test there is a check code ran and passed,
 * and it is the one column that can be green.
 */

export const TRACE_COLUMNS = [
  { key: 'requirement_id', label: 'Requirement' },
  { key: 'acceptance_criterion_id', label: 'Criterion' },
  { key: 'design_section_id', label: 'Design' },
  { key: 'task_id', label: 'Task' },
  { key: 'test_ref', label: 'Test' },
] as const satisfies readonly { key: keyof ComplianceTrace; label: string }[];

export type TraceColumn = (typeof TRACE_COLUMNS)[number]['key'];

export interface RuleGroup {
  readonly ruleKey: string;
  readonly rows: readonly ComplianceTrace[];
}

/** Rows grouped by rule, rules in the order they first appear. */
export function groupByRule(traces: readonly ComplianceTrace[]): readonly RuleGroup[] {
  const order: string[] = [];
  const rows = new Map<string, ComplianceTrace[]>();
  for (const trace of traces) {
    const list = rows.get(trace.rule_key);
    if (list === undefined) {
      order.push(trace.rule_key);
      rows.set(trace.rule_key, [trace]);
    } else {
      list.push(trace);
    }
  }
  return order.map((ruleKey) => ({ ruleKey, rows: rows.get(ruleKey) ?? [] }));
}

/**
 * How far one row's chain reaches: the index of the last filled column, or -1 when the
 * rule reached nothing at all.
 */
export function reach(trace: ComplianceTrace): number {
  let last = -1;
  TRACE_COLUMNS.forEach((column, index) => {
    if (trace[column.key] !== null) last = index;
  });
  return last;
}

export type TraceState = 'no-pack' | 'no-rules' | 'traced';

export function traceState(coverage: ComplianceCoverage): TraceState {
  if (coverage.pack_version === '0.0.0') return 'no-pack';
  if (coverage.applicable_rules === 0) return 'no-rules';
  return 'traced';
}

/** "4 of 6 rules reach a task", the measure `coverage_rate` is defined over. */
export function coverageHeadline(coverage: ComplianceCoverage): string {
  switch (traceState(coverage)) {
    case 'no-pack':
      return 'No compliance pack is installed, so nothing was traced';
    case 'no-rules':
      return 'No rule in the compliance pack applies to this spec';
    case 'traced': {
      const rules = coverage.applicable_rules;
      return `${String(coverage.traced_to_task)} of ${String(rules)} ${
        rules === 1 ? 'rule reaches' : 'rules reach'
      } a task`;
    }
  }
}

export function percent(rate: number): string {
  return `${String(Math.round(rate * 100))}%`;
}

/** A violation's verdict: blocking is a refusal (red); the others are recorded (amber). */
export function severityVerdict(severity: ComplianceSeverity): Verdict {
  return severity === 'blocking' ? 'fail' : 'warn';
}

export const SEVERITY_WORD: Readonly<Record<ComplianceSeverity, string>> = {
  blocking: 'Blocking',
  warning: 'Warning',
  advisory: 'Advisory',
};
