'use client';

import { useId, useState } from 'react';
import { ErrorNote } from '@/components/workspace/error-note';
import { explainError, type ErrorExplanation } from '@/components/workspace/explain-error';
import { announce, focusMain } from '@/components/workspace/announcer';
import { useRouter } from 'next/navigation';
import { createClient, type ApprovalDecision } from '@agentforge/contract';

/**
 * Recording a decision.
 *
 * A stale hash is explained, not retried. If the artifact changed while the pane was
 * open the server answers `HASH_MISMATCH` with 409 and nothing moves; this does not
 * silently refetch and resubmit, because that would approve bytes the reviewer never
 * read — precisely the failure the hash binding exists to prevent.
 *
 * It branches on the error *code* from the typed client rather than on message text,
 * which is what that client is for.
 */

const client = createClient();

/**
 * Each decision with the verdict it records. The tone is the one place colour appears on
 * these controls, as a dot beside the word, because recording a decision is recording a
 * verdict; the words carry the meaning on their own.
 */
const DECISIONS: readonly {
  value: ApprovalDecision;
  label: string;
  /** What the primary button says when this decision is selected. */
  action: string;
  hint: string;
  tone: 'pass' | 'warn' | 'fail';
}[] = [
  {
    value: 'approve',
    label: 'Approve',
    action: 'Approve this version',
    hint: 'Binds your account and this hash into the audit log, permanently.',
    tone: 'pass',
  },
  {
    value: 'request_changes',
    label: 'Request changes',
    action: 'Request changes',
    hint: 'Returns the spec to drafting. The agent redrafts from your comment, so say what needs to change.',
    tone: 'warn',
  },
  {
    value: 'reject',
    label: 'Reject',
    action: 'Reject this version',
    hint: 'Returns the spec to drafting and records the rejection. Say why in the comment.',
    tone: 'fail',
  },
];

export function DecideControls({
  specId,
  kind,
  contentHash,
  expectedVersion,
  required = 1,
  approvers = [],
  you = null,
  canApprove = true,
}: {
  specId: string;
  kind: 'context' | 'requirements' | 'design' | 'tasks';
  contentHash: string;
  expectedVersion: number;
  /** Different people this spec needs to approve each document. */
  required?: number;
  /** Who has already approved this exact version. */
  approvers?: readonly string[];
  /** The signed-in person's email, the id their decisions are recorded under. */
  you?: string | null;
  /** False for a viewer: they see why, and no controls the server would refuse. */
  canApprove?: boolean;
}) {
  const router = useRouter();
  const commentId = useId();
  const hashNoteId = useId();

  const youApproved = you !== null && approvers.includes(you);
  const offered = youApproved ? DECISIONS.filter((d) => d.value !== 'approve') : DECISIONS;
  const [decision, setDecision] = useState<ApprovalDecision>(offered[0]?.value ?? 'approve');
  const [comment, setComment] = useState('');
  const [error, setError] = useState<ErrorExplanation | null>(null);
  const [pending, setPending] = useState(false);

  const selected = DECISIONS.find((item) => item.value === decision);
  // Sending a document back needs a reason: the agent redrafts from it, and the API refuses
  // a send-back without one. The hint above the box says so, so the button is never
  // disabled without a visible reason.
  const needsComment = decision !== 'approve' && comment.trim().length === 0;

  async function submit(): Promise<void> {
    if (needsComment) return;
    setError(null);
    setPending(true);

    try {
      const result = await client.decideArtifact(specId, kind, {
        content_hash: contentHash,
        decision,
        comment: comment.trim().length === 0 ? null : comment.trim(),
        expected_version: expectedVersion,
      });

      router.refresh();
      router.push(`/workspace/${specId}`);
      announce(
        decision !== 'approve'
          ? 'Changes requested. The agent will redraft.'
          : result.approvals_needed > 0
            ? `Approved. ${String(result.approvals_needed)} more approver(s) needed before it moves on.`
            : 'Approved. The decision is recorded against this content hash.',
      );
      // The control that had focus is about to unmount; without this focus falls to the
      // top of the page.
      window.setTimeout(focusMain, 0);
    } catch (caught) {
      setError(explainError(caught, 'The decision could not be recorded. Nothing was changed.'));
      setPending(false);
    }
  }

  const progress =
    required > 1 ? (
      <p className="decide__progress">
        Approvals: {approvers.length} of {required}
        {approvers.length > 0 && <> ({approvers.join(', ')})</>}.
        {youApproved && ' You approved this version; the rest must come from someone else.'}
      </p>
    ) : null;

  if (!canApprove) {
    return (
      <section className="decide" aria-label="Record a decision">
        {progress}
        <p className="decide__readonly">
          You’re a viewer, so you can read this but not approve it. An owner can change your role on
          the <a href="/team">Team page</a>.
        </p>
      </section>
    );
  }

  return (
    <section className="decide" aria-label="Record a decision">
      {progress}
      <div className="decide__row" role="group" aria-label="Decision">
        {offered.map((item) => (
          <button
            className={`decide__opt decide__opt--${item.tone}${decision === item.value ? ' is-on' : ''}`}
            key={item.value}
            type="button"
            aria-pressed={decision === item.value}
            onClick={() => {
              setDecision(item.value);
            }}
          >
            <span className="decide__dot" aria-hidden="true" />
            {item.label}
          </button>
        ))}
      </div>

      {selected !== undefined && <p className="decide__hint">{selected.hint}</p>}

      <label className="visually-hidden" htmlFor={commentId}>
        Comment
      </label>
      <textarea
        className="decide__comment"
        id={commentId}
        rows={2}
        value={comment}
        placeholder={
          decision === 'approve' ? 'Comment (optional)' : 'What needs to change, and why?'
        }
        onChange={(event) => {
          setComment(event.target.value);
        }}
      />

      {error !== null && (
        <ErrorNote
          className="decide__error"
          error={error}
          onRetry={() => {
            void submit();
          }}
        />
      )}

      <button
        className={`decide__go${decision === 'approve' ? '' : ' decide__go--quiet'}`}
        type="button"
        disabled={pending || needsComment}
        aria-describedby={hashNoteId}
        onClick={() => {
          void submit();
        }}
      >
        {pending ? 'Recording…' : (selected?.action ?? 'Submit')}
      </button>
      {/* What the press binds, on screen beside the button rather than inside its name:
          the name stays short for voice control, and the hash is read as its description. */}
      <p className="decide__binds" id={hashNoteId}>
        Binds to <code>{contentHash.slice(0, 12)}</code>
        <span className="visually-hidden">, the first twelve characters of the content hash</span>
      </p>
    </section>
  );
}
