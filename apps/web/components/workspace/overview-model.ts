import type { OverviewResponse, SpecState } from '@agentforge/contract';

/**
 * The overview, read for a person. Pure, so every sentence and number on the workspace
 * home is computed from `GET /api/overview` and tested against it.
 */

export type RefusalCheck = keyof OverviewResponse['gate']['refused'];

export const REFUSAL_ROWS: readonly {
  readonly key: RefusalCheck;
  readonly label: string;
  readonly what: string;
}[] = [
  { key: 'tests', label: 'Tests', what: 'the tests failed at the commit' },
  {
    key: 'proof',
    label: 'Fail-before proof',
    what: 'the named tests already passed before the change',
  },
  { key: 'scope', label: 'Scope', what: 'the change went outside the task, or deleted a test' },
  { key: 'secrets', label: 'Secrets', what: 'the change added a credential' },
];

export function refusals(overview: OverviewResponse): number {
  const r = overview.gate.refused;
  return r.tests + r.proof + r.scope + r.secrets;
}

/** The headline: what, if anything, is waiting on the reader. */
export function overviewHeadline(overview: OverviewResponse): string {
  const waiting = overview.specs.awaiting_you;
  if (overview.specs.total === 0) return 'Nothing here yet';
  if (waiting === 0) return 'Nothing is waiting on you';
  return waiting === 1 ? '1 spec is waiting on you' : `${String(waiting)} specs are waiting on you`;
}

export function percent(rate: number): string {
  return `${(rate * 100).toFixed(1)}%`;
}

export function usd(value: number): string {
  return `$${value.toFixed(value >= 1 ? 2 : 4)}`;
}

/** Width of one refusal bar, against the largest, as a percentage. Zero stays zero. */
export function barWidth(count: number, max: number): number {
  if (count <= 0 || max <= 0) return 0;
  return Math.max(4, Math.round((count / max) * 100));
}

/** The six stages of the strip, and which one a state sits in (1-6), or 0 for failed. */
export const STAGE_NAMES = [
  'Context',
  'Requirements',
  'Design',
  'Tasks',
  'Implement',
  'Verified',
] as const;

export function stageIndex(state: SpecState): number {
  switch (state) {
    case 'CREATED':
    case 'CONTEXT_SCANNING':
    case 'CONTEXT_READY':
      return 1;
    case 'REQ_DRAFTING':
    case 'REQ_AWAITING_CLARIFICATION':
    case 'REQ_AWAITING_APPROVAL':
    case 'REQ_APPROVED':
      return 2;
    case 'DESIGN_DRAFTING':
    case 'DESIGN_AWAITING_APPROVAL':
    case 'DESIGN_APPROVED':
      return 3;
    case 'TASKS_GENERATED':
      return 4;
    case 'READY_FOR_IMPLEMENTATION':
    case 'IMPLEMENTING':
      return 5;
    case 'DONE':
      return 6;
    case 'FAILED':
      return 0;
  }
}
