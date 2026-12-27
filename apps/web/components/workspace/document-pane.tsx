import Link from 'next/link';
import type { ArtifactKind, ContextEvidence, SpecState, TaskRow } from '@agentforge/contract';
import { ContentHash } from '@/components/workspace/hash';
import { Markdown } from '@/components/ui/markdown';
import { Grounding } from '@/components/workspace/grounding';
import { TaskProgress } from '@/components/workspace/task-progress';
import { DecideControls } from '@/components/workspace/decide-controls';
import { DocDiff, type DocDiffProps } from '@/components/workspace/doc-diff';

/**
 * The document pane.
 *
 * Where reading and deciding happen together, and the reason approval is not a button in
 * the chat. A reviewer approving sixteen requirements is binding their name to a content
 * hash permanently; the document, the hash and the controls therefore sit in one place,
 * and getting here requires opening the artifact.
 *
 * The decision controls appear only when the spec is at this artifact's gate and this is
 * the current version. An older version cannot be approved at all — the approval binds
 * to bytes, and those are not the current bytes.
 */

export interface PaneVersion {
  readonly version: number;
  readonly contentHash: string;
}

export function DocumentPane({
  specId,
  kind,
  contentMd,
  contentHash,
  version,
  versions,
  isHead,
  atGate,
  specVersion,
  specStatus,
  evidence,
  tasks,
  diff,
  approval,
}: {
  specId: string;
  kind: ArtifactKind;
  contentMd: string;
  contentHash: string;
  version: number;
  versions: readonly PaneVersion[];
  isHead: boolean;
  atGate: boolean;
  specVersion: number;
  specStatus: SpecState;
  /** Evidence rows, for the context document only. */
  evidence: readonly ContextEvidence[];
  /** Live task rows, for the tasks document only. */
  tasks: readonly TaskRow[];
  /**
   * The change from the previous version, when the reader asked for it (`&changes=1`).
   * Null shows the document itself.
   */
  diff: DocDiffProps | null;
  /** Who has approved the current version, how many it needs, and whether you may. */
  approval?: {
    readonly required: number;
    readonly approvers: readonly string[];
    readonly you: string | null;
    readonly canApprove: boolean;
  };
}) {
  const headVersion = versions[versions.length - 1]?.version ?? version;
  const base = `/workspace/${specId}?doc=${kind}&v=${String(version)}`;
  const hasPrevious = versions.some((row) => row.version < version);

  return (
    <aside className="pane" aria-label={`${kind} document`}>
      <header className="pane__head">
        {/* Phone only (the stylesheet hides it elsewhere): the document is a sheet in
            front of the conversation there, so it needs a labelled way back. */}
        <Link className="pane__back" href={`/workspace/${specId}`}>
          <span aria-hidden="true">←</span> Conversation
        </Link>

        <span className="pane__name mono">{kind}.md</span>

        {versions.length > 1 && (
          <nav className="pane__versions" aria-label="Versions">
            {versions.map((row) => (
              <Link
                className={`pane__ver${row.version === version ? ' is-on' : ''}`}
                key={row.version}
                // Stays in the changes view while moving between versions, except to the
                // first, which has nothing before it to compare with.
                href={`/workspace/${specId}?doc=${kind}&v=${String(row.version)}${
                  diff !== null && row.version > (versions[0]?.version ?? 1) ? '&changes=1' : ''
                }`}
                aria-current={row.version === version ? 'page' : undefined}
              >
                v{row.version}
              </Link>
            ))}
          </nav>
        )}

        {/* Only once there is something to compare with. Links, not state: the view is
            part of the address, so "look at what changed in v3" can be sent to someone. */}
        {hasPrevious && (
          <nav className="pane__views" aria-label="View">
            <Link
              className={`pane__view${diff === null ? ' is-on' : ''}`}
              href={base}
              aria-current={diff === null ? 'page' : undefined}
            >
              Document
            </Link>
            <Link
              className={`pane__view${diff === null ? '' : ' is-on'}`}
              href={`${base}&changes=1`}
              aria-current={diff === null ? undefined : 'page'}
            >
              Changes
            </Link>
          </nav>
        )}

        <Link className="pane__close" href={`/workspace/${specId}`} aria-label="Close document">
          ✕
        </Link>
      </header>

      <ContentHash value={contentHash} />

      <div
        className="pane__doc"
        // A scrollable region has to be reachable by keyboard, or a long document cannot be
        // read without a mouse. It is a region because a focusable element with no role
        // and no name tells a screen reader nothing about what it landed on.
        role="region"
        aria-label={`${kind} document text`}
        tabIndex={0}
      >
        {diff === null ? (
          <>
            {kind === 'context' && <Grounding evidence={evidence} />}
            {kind === 'tasks' && <TaskProgress specId={specId} tasks={tasks} />}
            <Markdown source={contentMd} headingOffset={1} />
          </>
        ) : (
          <DocDiff {...diff} />
        )}
      </div>

      {atGate && isHead && (
        <DecideControls
          specId={specId}
          kind={kind}
          contentHash={contentHash}
          expectedVersion={specVersion}
          {...(approval ?? {})}
        />
      )}

      {atGate && !isHead && (
        <div className="pane__note">
          Decisions bind to a content hash, so only the current version can be approved.{' '}
          <Link href={`/workspace/${specId}?doc=${kind}&v=${String(headVersion)}`}>
            Go to v{headVersion}
          </Link>
          .
        </div>
      )}

      {!atGate && (
        <div className="pane__note pane__note--quiet">
          Not at this gate — the spec is <code>{specStatus}</code>.
        </div>
      )}
    </aside>
  );
}
