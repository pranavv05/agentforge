import {
  APPROVAL_STATE_FOR_ARTIFACT,
  type ActorType,
  type AuditEntry,
  type SpecState,
} from '@agentforge/contract';
import type { Verdict } from '@/components/workspace/gate-model';

/**
 * The audit log, read for a person.
 *
 * Pure so the sentence at the top of the timeline is computed from the log and tested
 * against it, never written by hand: "3 approvals, all by people" is a claim about the
 * record, and it should only ever say what the record says.
 */

/** The state each approval gate moves to when a person approves. */
const APPROVED_STATE: Readonly<Partial<Record<SpecState, SpecState>>> = {
  REQ_AWAITING_APPROVAL: 'REQ_APPROVED',
  DESIGN_AWAITING_APPROVAL: 'DESIGN_APPROVED',
  TASKS_GENERATED: 'READY_FOR_IMPLEMENTATION',
};

const GATES: ReadonlySet<SpecState> = new Set(
  Object.values(APPROVAL_STATE_FOR_ARTIFACT).flatMap((state) => (state === null ? [] : [state])),
);

/** An entry that records an approval: a gate state moving to its approved state. */
export function isApproval(entry: Pick<AuditEntry, 'from_state' | 'to_state'>): boolean {
  return (
    entry.from_state !== null &&
    GATES.has(entry.from_state) &&
    APPROVED_STATE[entry.from_state] === entry.to_state
  );
}

/** An entry that sends a document back from its gate rather than approving it. */
export function isSentBack(entry: Pick<AuditEntry, 'from_state' | 'to_state'>): boolean {
  return entry.from_state !== null && GATES.has(entry.from_state) && !isApproval(entry);
}

export interface AuditSummary {
  readonly entries: number;
  readonly approvals: number;
  readonly approvalsByPeople: number;
  readonly byActor: Readonly<Record<ActorType, number>>;
}

export function summariseAudit(entries: readonly AuditEntry[]): AuditSummary {
  const byActor: Record<ActorType, number> = { human: 0, agent: 0, orchestrator: 0, system: 0 };
  let approvals = 0;
  let approvalsByPeople = 0;
  for (const entry of entries) {
    byActor[entry.actor_type] += 1;
    if (isApproval(entry)) {
      approvals += 1;
      if (entry.actor_type === 'human') approvalsByPeople += 1;
    }
  }
  return { entries: entries.length, approvals, approvalsByPeople, byActor };
}

/**
 * The approvals sentence. Says "all by people" only when every approval in the log was
 * recorded by a human actor, and names the exception otherwise, which the transition
 * table should make impossible and this sentence would therefore make visible.
 */
export function approvalsHeadline(summary: AuditSummary): string {
  const { approvals, approvalsByPeople } = summary;
  if (approvals === 0) return 'No approvals yet';
  const noun = approvals === 1 ? 'approval' : 'approvals';
  if (approvalsByPeople === approvals) {
    return approvals === 1
      ? '1 approval, by a person'
      : `${String(approvals)} ${noun}, all by people`;
  }
  return `${String(approvals)} ${noun}: ${String(approvalsByPeople)} by people, ${String(
    approvals - approvalsByPeople,
  )} not`;
}

export const ACTOR_LABEL: Readonly<Record<ActorType, string>> = {
  human: 'Person',
  agent: 'Agent',
  orchestrator: 'Orchestrator',
  system: 'System',
};

/**
 * The node colour of an entry. Only decisions and failures are verdicts: an approval is a
 * person's pass, a document sent back is amber, a failure is red. Every other transition
 * is a state change, not a verdict, so it is grey.
 */
export function entryVerdict(entry: Pick<AuditEntry, 'from_state' | 'to_state'>): Verdict {
  if (entry.to_state === 'FAILED') return 'fail';
  if (isApproval(entry)) return 'pass';
  if (isSentBack(entry)) return 'warn';
  return 'none';
}

/** `2026-12-20 14:03:07 UTC`: seconds included, because entries are often seconds apart. */
export function formatAuditTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  const pad = (value: number): string => String(value).padStart(2, '0');
  return (
    `${String(date.getUTCFullYear())}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())} ` +
    `${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())}:${pad(date.getUTCSeconds())} UTC`
  );
}
