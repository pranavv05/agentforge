import {
  APPROVAL_STATE_FOR_ARTIFACT,
  type ApprovalDecision,
  type ArtifactKind,
  DRAFTING_STATE_FOR_ARTIFACT,
  type SpecState,
  TransitionError,
  ValidationError,
} from '@agentforge/contract';
import { type Db, schema } from '@agentforge/db';
import { and, desc, eq } from 'drizzle-orm';
import { distinctApprovers, headArtifact } from './guards.ts';
import { newId } from './ids.ts';
import { newCorrelationId, runLogger } from './logger.ts';
import { appendAudit, requireSpec, transitionInTx } from './transition.ts';
import type { Actor } from './types.ts';

/**
 * Human approval decisions.
 *
 * This is the hash-binding gate in action. A decision must name the content hash the
 * reviewer actually saw; if the artifact has moved on since the page was rendered, the
 * submission is rejected with `HASH_MISMATCH` rather than being applied to content
 * nobody reviewed. That single check is the difference between a real gate and a
 * convention.
 *
 * The decision row and the resulting state change are written in one transaction, so
 * there is no window in which an approval exists but the spec has not advanced.
 */

export interface DecideArtifactInput {
  readonly specId: string;
  readonly kind: ArtifactKind;
  /** The hash of the content the reviewer saw. Must match the head version. */
  readonly contentHash: string;
  readonly decision: ApprovalDecision;
  readonly comment?: string | null;
  readonly actor: Actor;
  readonly expectedVersion: number;
  readonly correlationId?: string;
}

export interface DecideArtifactResult {
  readonly approvalId: string;
  /**
   * Approvals still needed before the spec moves on. 0 once it has moved; above 0 when
   * the spec needs more than one approver and this was not the last.
   */
  readonly approvalsNeeded: number;
  readonly spec: typeof schema.specs.$inferSelect;
  readonly correlationId: string;
}

/** Which state a decision moves the spec to. */
function targetState(kind: ArtifactKind, decision: ApprovalDecision): SpecState {
  if (decision === 'approve') {
    const approved: Partial<Record<ArtifactKind, SpecState>> = {
      requirements: 'REQ_APPROVED',
      design: 'DESIGN_APPROVED',
      // Approving the tasks releases the spec for implementation. This is the gate after
      // which the PreToolUse hook permits file edits, so it binds to the content hash
      // and names the human like any other approval.
      tasks: 'READY_FOR_IMPLEMENTATION',
    };
    const state = approved[kind];
    if (state === undefined) {
      throw new TransitionError(
        'PRECONDITION_FAILED',
        `artifact kind "${kind}" has no approval gate`,
        { kind },
      );
    }
    return state;
  }

  // Reject and request_changes both return to drafting; the comment distinguishes them
  // for the reviewer, and the audit log records which was used.
  return DRAFTING_STATE_FOR_ARTIFACT[kind];
}

export function decideArtifact(db: Db, input: DecideArtifactInput): DecideArtifactResult {
  const correlationId = input.correlationId ?? newCorrelationId();

  const gateState = APPROVAL_STATE_FOR_ARTIFACT[input.kind];
  if (gateState === null) {
    throw new TransitionError(
      'PRECONDITION_FAILED',
      `artifact kind "${input.kind}" is not subject to human approval`,
      { kind: input.kind },
    );
  }

  // The API refuses this too; checked here as well because the seed script and the eval
  // harness call in directly. A send-back with no reason gives the agent nothing to fix.
  if (input.decision !== 'approve' && (input.comment ?? '').trim().length === 0) {
    throw new ValidationError(
      'say what needs to change: a comment is required to reject or request changes',
      { kind: input.kind, decision: input.decision },
    );
  }

  const result = db.transaction(
    (tx): DecideArtifactResult => {
      const spec = requireSpec(tx, input.specId);

      if (spec.status !== gateState) {
        throw new TransitionError(
          'PRECONDITION_FAILED',
          `spec must be in ${gateState} to decide on ${input.kind}; it is in ${spec.status}`,
          {
            spec_id: spec.id,
            kind: input.kind,
            actual_state: spec.status,
            required_state: gateState,
          },
        );
      }

      const head = headArtifact(tx, spec.id, input.kind);
      if (head === undefined) {
        throw new TransitionError(
          'PRECONDITION_FAILED',
          `no ${input.kind} artifact exists to decide on`,
          { spec_id: spec.id, kind: input.kind },
        );
      }

      if (head.contentHash !== input.contentHash) {
        throw new TransitionError(
          'HASH_MISMATCH',
          `the submitted content hash does not match the current ${input.kind} version ` +
            `(submitted ${input.contentHash.slice(0, 12)}, current ${head.contentHash.slice(0, 12)}). ` +
            'The artifact changed after it was rendered; re-read it before deciding.',
          {
            spec_id: spec.id,
            kind: input.kind,
            submitted_hash: input.contentHash,
            current_hash: head.contentHash,
            current_version: head.version,
          },
        );
      }

      // One person, one approval. A second click by the same reviewer would otherwise
      // look like progress toward a two-person rule while adding nothing to it.
      if (input.decision === 'approve') {
        const already = distinctApprovers(tx, spec.id, input.kind, head.id);
        if (already.includes(input.actor.id)) {
          throw new TransitionError(
            'PRECONDITION_FAILED',
            `you have already approved this ${input.kind} version; it needs ` +
              `${String(spec.requiredApprovals - already.length)} more approver(s), and they must be someone else`,
            {
              spec_id: spec.id,
              kind: input.kind,
              required_approvals: spec.requiredApprovals,
              approvers: already,
            },
          );
        }
      }

      const approvalId = newId('apr');
      tx.insert(schema.approvals)
        .values({
          id: approvalId,
          specId: spec.id,
          artifactKind: input.kind,
          artifactVersionId: head.id,
          contentHash: head.contentHash,
          decision: input.decision,
          comment: input.comment ?? null,
          actor: input.actor.id,
          createdAt: new Date().toISOString(),
        })
        .run();

      // Not the last approver yet: record it, write it to the audit log as progress, and
      // leave the spec where it is. The spec version does not move, so the next reviewer's
      // expected_version still holds.
      if (input.decision === 'approve') {
        const approvers = distinctApprovers(tx, spec.id, input.kind, head.id);
        const needed = spec.requiredApprovals - approvers.length;
        if (needed > 0) {
          appendAudit(tx, {
            specId: spec.id,
            fromState: spec.status,
            toState: spec.status,
            actor: input.actor,
            reason:
              `${input.kind} approval ${String(approvers.length)} of ${String(spec.requiredApprovals)} ` +
              `at ${head.contentHash.slice(0, 12)}`,
            payload: {
              decision: input.decision,
              artifact_kind: input.kind,
              artifact_version: head.version,
              content_hash: head.contentHash,
              approval_id: approvalId,
              approvals: approvers.length,
              required_approvals: spec.requiredApprovals,
            },
            correlationId,
          });
          return { approvalId, approvalsNeeded: needed, spec, correlationId };
        }
      }

      // The approval row must exist before the transition runs: the
      // `*_approved_and_unchanged` guard reads it.
      const transitioned = transitionInTx(tx, {
        specId: spec.id,
        from: spec.status,
        to: targetState(input.kind, input.decision),
        actor: input.actor,
        expectedVersion: input.expectedVersion,
        reason:
          input.decision === 'approve'
            ? `${input.kind} approved at ${head.contentHash.slice(0, 12)}`
            : `${input.kind} ${input.decision.replace('_', ' ')}`,
        payload: {
          decision: input.decision,
          artifact_kind: input.kind,
          artifact_version: head.version,
          content_hash: head.contentHash,
          approval_id: approvalId,
        },
        correlationId,
      });

      return { approvalId, approvalsNeeded: 0, spec: transitioned.spec, correlationId };
    },
    { behavior: 'immediate' },
  );

  runLogger(correlationId, { spec_id: input.specId }).info(
    { kind: input.kind, decision: input.decision, actor: input.actor.id },
    'artifact decision recorded',
  );

  return result;
}

/** Every decision for a spec, newest first. */
export function listApprovals(
  db: Db,
  specId: string,
): readonly (typeof schema.approvals.$inferSelect)[] {
  return db
    .select()
    .from(schema.approvals)
    .where(eq(schema.approvals.specId, specId))
    .orderBy(desc(schema.approvals.createdAt), desc(schema.approvals.id))
    .all();
}

/** The most recent decision for one artifact kind, or `undefined`. */
export function latestApproval(
  db: Db,
  specId: string,
  kind: ArtifactKind,
): typeof schema.approvals.$inferSelect | undefined {
  return db
    .select()
    .from(schema.approvals)
    .where(and(eq(schema.approvals.specId, specId), eq(schema.approvals.artifactKind, kind)))
    .orderBy(desc(schema.approvals.createdAt), desc(schema.approvals.id))
    .limit(1)
    .all()[0];
}

/** Who has approved the current version of one artifact, and how many more it needs. */
export interface ApprovalProgress {
  readonly kind: ArtifactKind;
  readonly artifactVersionId: string | null;
  readonly required: number;
  readonly approvers: readonly string[];
}

export function approvalProgress(db: Db, specId: string, kind: ArtifactKind): ApprovalProgress {
  return db.transaction((tx) => {
    const spec = requireSpec(tx, specId);
    const head = headArtifact(tx, specId, kind);
    return {
      kind,
      artifactVersionId: head?.id ?? null,
      required: spec.requiredApprovals,
      approvers: head === undefined ? [] : distinctApprovers(tx, specId, kind, head.id),
    };
  });
}
