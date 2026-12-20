import Link from 'next/link';
import type { ArtifactKind } from '@agentforge/contract';
import { short, type GateStage } from '@/components/workspace/gate-model';

/**
 * The six stages of a spec, across the top of its thread.
 *
 * The point of this strip is the second line under each done stage: who approved it and
 * the first twelve characters of the hash the approval is bound to. That is the
 * governance claim made visible — a stage is not "done" because a model said so, it is
 * done because a named person signed specific bytes — and it is on screen all the time
 * rather than one click into an audit log.
 *
 * Stages that have something to read are links: a document stage opens that document,
 * and Implement and Verified open the gate record. Stages with nothing behind them yet are
 * plain text, because a link to an empty pane is a broken promise.
 *
 * No hooks, so it renders on the server and in tests alike.
 */

const ARTIFACT_OF: Readonly<Record<GateStage['key'], ArtifactKind | 'gate'>> = {
  context: 'context',
  requirements: 'requirements',
  design: 'design',
  tasks: 'tasks',
  implement: 'gate',
  verified: 'gate',
};

const STATE_WORD: Readonly<Record<GateStage['state'], string>> = {
  done: 'done',
  current: 'current stage',
  upcoming: 'not started',
  skipped: 'skipped',
  failed: 'failed',
};

/** The second line under a stage's name. */
export function stageNote(stage: GateStage, currentLabel: string): string {
  switch (stage.state) {
    case 'done':
      return stage.approved_by === null ? 'Done' : `Approved by ${stage.approved_by}`;
    case 'current':
      return currentLabel;
    case 'upcoming':
      return 'Not yet';
    case 'skipped':
      return 'Not needed for new code';
    case 'failed':
      return 'Failed here';
  }
}

function Node({ state, index }: { state: GateStage['state']; index: number }) {
  return (
    <span className="step__node" aria-hidden="true">
      {state === 'done' ? (
        <svg viewBox="0 0 16 16" width="12" height="12" focusable="false">
          <path
            d="M3.8 8.4l2.6 2.6 5.8-6"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.9"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      ) : state === 'failed' ? (
        <svg viewBox="0 0 16 16" width="12" height="12" focusable="false">
          <path
            d="M4.5 4.5l7 7M11.5 4.5l-7 7"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.9"
            strokeLinecap="round"
          />
        </svg>
      ) : state === 'skipped' ? (
        <svg viewBox="0 0 16 16" width="12" height="12" focusable="false">
          <path d="M4 8h8" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
        </svg>
      ) : (
        <span className="step__num">{index + 1}</span>
      )}
    </span>
  );
}

export function StageStepper({
  specId,
  stages,
  available,
  awaiting,
  currentLabel,
}: {
  specId: string;
  stages: readonly GateStage[];
  /** Which documents exist, so only stages with something behind them become links. */
  available: ReadonlySet<ArtifactKind | 'gate'>;
  /** True when the current stage is waiting on a person, which is the one amber state. */
  awaiting: boolean;
  /** The spec's state in words, shown under the current stage. */
  currentLabel: string;
}) {
  return (
    <nav className="stepper" aria-label="Spec stages">
      <ol className="stepper__list">
        {stages.map((stage, index) => {
          const target = ARTIFACT_OF[stage.key];
          const reachable =
            available.has(target) && (stage.state === 'done' || stage.state === 'current');
          const tone = stage.state === 'current' && awaiting ? 'wait' : stage.state;
          const note = stageNote(stage, currentLabel);

          const body = (
            <>
              <Node state={stage.state} index={index} />
              <span className="step__text">
                <span className="step__label">{stage.label}</span>
                <span className="visually-hidden">, {STATE_WORD[stage.state]}. </span>
                <span className="step__note" title={note}>
                  {note}
                </span>
                {stage.content_hash !== null && (
                  <code className="step__hash" title={stage.content_hash}>
                    <span className="visually-hidden">bound to hash </span>
                    {short(stage.content_hash)}
                  </code>
                )}
              </span>
            </>
          );

          return (
            <li
              className={`step step--${tone}`}
              key={stage.key}
              aria-current={stage.state === 'current' ? 'step' : undefined}
            >
              {reachable ? (
                <Link className="step__hit" href={`/workspace/${specId}?doc=${target}`}>
                  {body}
                </Link>
              ) : (
                <span className="step__hit">{body}</span>
              )}
            </li>
          );
        })}
      </ol>
    </nav>
  );
}
