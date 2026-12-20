import type { GateRunView } from '@agentforge/contract';
import {
  formatTimestamp,
  newestFirst,
  outOfScope,
  runChecks,
  runVerdict,
  short,
  splitTestRef,
  summarise,
  taskLabel,
  taskVerdict,
  verdictWord,
  type Check,
  type GateTask,
} from '@/components/workspace/gate-model';
import { VerdictGlyph } from '@/components/workspace/verdict-glyph';

/**
 * The gate record: every task, and every time code was asked whether it was done.
 *
 * This is the screen that answers "isn't this just prompting an AI?". An agent can claim
 * anything; what it cannot do is mark a task complete. Completion goes through the gate,
 * and each run of the gate is shown here as rows a reader can check one by one — the
 * tests at the exact commit, the proof that the named tests failed before the change, and
 * whether the diff stayed inside the task — with the failed runs kept next to the one
 * that finally passed, because the record is append-only and the refusals are the point.
 *
 * Built from native `<details>` rather than state, so it renders on the server, works
 * before hydration and without JavaScript, and needs no focus management of its own.
 */

function CheckRow({ check }: { check: Check }) {
  return (
    <li className={`check check--${check.verdict}`}>
      <VerdictGlyph verdict={check.verdict} />
      <div className="check__body">
        <p className="check__line">
          <span className="check__label">{check.label}</span>
          <span className="visually-hidden">: {verdictWord(check.verdict)}. </span>
          <span className="check__head">{check.headline}</span>
        </p>
        {check.evidence.length > 0 && (
          <p className="check__ev">
            {check.evidence.map((item, index) => (
              <span className="check__evItem" key={`${String(index)}-${item}`}>
                {index === 0 && check.key !== 'scope' ? <code>{item}</code> : item}
              </span>
            ))}
          </p>
        )}
      </div>
    </li>
  );
}

const CHANGE_MARK: Readonly<Record<string, string>> = {
  added: 'A',
  modified: 'M',
  deleted: 'D',
  renamed: 'R',
};

function ScopeFiles({ run }: { run: GateRunView }) {
  if (run.scope === null || run.scope.files.length === 0) return null;
  const outside = outOfScope(run.scope).length;

  return (
    <div className="gsub">
      <h4 className="gsub__title">
        Changed files
        <span className="gsub__count">
          {run.scope.files.length} · {outside} outside
        </span>
      </h4>
      <ul className="files">
        {run.scope.files.map((file) => (
          <li className={`file${file.in_scope ? '' : ' file--out'}`} key={file.path}>
            <span className="file__change" title={file.change}>
              <span aria-hidden="true">{CHANGE_MARK[file.change] ?? '?'}</span>
              <span className="visually-hidden">{file.change}</span>
            </span>
            <code className="file__path">{file.path}</code>
            <span className="file__in">{file.in_scope ? 'in scope' : 'out of scope'}</span>
            {file.reason.length > 0 && <span className="file__why">{file.reason}</span>}
          </li>
        ))}
      </ul>
    </div>
  );
}

function Trace({ run }: { run: GateRunView }) {
  if (run.test_refs.length === 0) return null;

  return (
    <div className="gsub">
      <h4 className="gsub__title">
        Criterion → test
        <span className="gsub__count">{run.test_refs.length}</span>
      </h4>
      <ul className="trace">
        {run.test_refs.map((ref) => {
          const { file, name } = splitTestRef(ref.test_ref);
          return (
            <li className="trace__row" key={`${ref.criterion_id}-${ref.test_ref}`}>
              <code className="trace__crit">{ref.criterion_id}</code>
              <span className="trace__arrow" aria-hidden="true">
                →
              </span>
              <span className="visually-hidden"> is mapped to </span>
              <span className="trace__test">
                <code className="trace__file">{file}</code>
                {name !== null && <span className="trace__name">{name}</span>}
              </span>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function Tail({ label, text }: { label: string; text: string }) {
  if (text.trim().length === 0) return null;
  return (
    <details className="tail">
      <summary className="tail__sum">{label}</summary>
      {/* Focusable so a long log can be scrolled by keyboard; a region with a name, because
          a focusable element with neither tells a screen reader nothing. */}
      <pre className="tail__pre" tabIndex={0} role="region" aria-label={label}>
        {text}
      </pre>
    </details>
  );
}

/** "All checks green", or which rows are not, by name. */
export function runSummary(checks: readonly Check[]): string {
  const red = checks.filter((c) => c.verdict === 'fail').map((c) => c.label.toLowerCase());
  const amber = checks.filter((c) => c.verdict === 'warn').map((c) => c.label.toLowerCase());
  const grey = checks.filter((c) => c.verdict === 'none').length;

  if (red.length > 0) return `Failed · ${red.join(', ')}`;
  if (amber.length > 0) return `Passed with a warning · ${amber.join(', ')}`;
  return grey === 0 ? 'All checks green' : `Green · ${String(grey)} not checked`;
}

function Run({ run, number, open }: { run: GateRunView; number: number; open: boolean }) {
  const checks = runChecks(run);
  const verdict = runVerdict(run);

  return (
    <li className="gruns__item">
      <details className={`grun grun--${verdict}`} open={open}>
        <summary className="grun__sum">
          <VerdictGlyph verdict={verdict} />
          <span className="grun__name">Run {number}</span>
          <span className="grun__verdict">{runSummary(checks)}</span>
          <span className="grun__meta">
            <code>{short(run.commit_sha)}</code>
            <time dateTime={run.created_at}>{formatTimestamp(run.created_at)}</time>
          </span>
        </summary>

        <div className="grun__body">
          <ul className="checks" aria-label={`Run ${String(number)} checks`}>
            {checks.map((check) => (
              <CheckRow check={check} key={check.key} />
            ))}
          </ul>

          <ScopeFiles run={run} />
          <Trace run={run} />

          <div className="grun__tails">
            <Tail label="Test output, last lines" text={run.output_tail} />
            {run.proof !== null && (
              <Tail label="Fail-before output, last lines" text={run.proof.output_tail} />
            )}
          </div>

          <p className="grun__by">
            Requested by {run.requested_by} · commit{' '}
            <code title={run.commit_sha}>{run.commit_sha}</code>
          </p>
        </div>
      </details>
    </li>
  );
}

function Task({ task }: { task: GateTask }) {
  const runs = newestFirst(task.runs);
  const verdict = taskVerdict(task.status);

  return (
    <li className={`gtask gtask--${verdict}`}>
      <article aria-labelledby={`gtask-${task.task_key}`}>
        <header className="gtask__head">
          <code className="gtask__key">{task.task_key}</code>
          <h3 className="gtask__title" id={`gtask-${task.task_key}`}>
            {task.title}
          </h3>
          <span className={`badge badge--${verdict}`}>
            <VerdictGlyph verdict={verdict} size={12} />
            {taskLabel(task.status)}
          </span>
        </header>

        {(task.verifies.length > 0 || task.start_commit !== null) && (
          <p className="gtask__meta">
            {task.verifies.length > 0 && (
              <span>
                Verifies{' '}
                {task.verifies.map((id) => (
                  <code className="gtask__ac" key={id}>
                    {id}
                  </code>
                ))}
              </span>
            )}
            {task.start_commit !== null && (
              <span>
                Claimed at <code title={task.start_commit}>{short(task.start_commit)}</code>
              </span>
            )}
          </p>
        )}

        {runs.length === 0 ? (
          <p className="gtask__empty">
            {task.status === 'completed'
              ? 'Marked complete with no gate run on record.'
              : 'No gate run yet. When Claude Code calls complete_task, the tests run here and the result is recorded.'}
          </p>
        ) : (
          <ol className="gruns" aria-label={`${task.task_key} gate runs, newest first`}>
            {runs.map((run, index) => (
              <Run run={run} number={runs.length - index} open={index === 0} key={run.id} />
            ))}
          </ol>
        )}
      </article>
    </li>
  );
}

export function GateView({ tasks }: { tasks: readonly GateTask[] }) {
  const summary = summarise(tasks);

  return (
    <div className="gate">
      <header className="gate__intro">
        <h2 className="gate__title">The model proposes. Code decides.</h2>
        <p className="gate__lede">
          A task is marked done only through the gate. It runs the repository&rsquo;s tests at the
          exact commit and, where it is enabled, reruns the named tests at the starting commit to
          show they failed before the change and compares the diff with the task&rsquo;s scope.
          Every run is kept, including the ones that failed.
        </p>
      </header>

      <dl className="gate__stats">
        <div className="gstat">
          <dt>Verified</dt>
          <dd className="tabular">
            {summary.verified}
            <span className="gstat__of">/{summary.tasks}</span>
          </dd>
        </div>
        <div className="gstat">
          <dt>Gate runs</dt>
          <dd className="tabular">{summary.runs}</dd>
        </div>
        <div className={`gstat${summary.failed > 0 ? ' gstat--fail' : ''}`}>
          <dt>Failed a check</dt>
          <dd className="tabular">{summary.failed}</dd>
        </div>
      </dl>

      {tasks.length === 0 ? (
        <p className="gate__empty">
          No tasks yet. The gate record starts once the tasks document is approved and work is
          handed to Claude Code.
        </p>
      ) : (
        <ol className="gate__tasks">
          {tasks.map((task) => (
            <Task task={task} key={task.task_key} />
          ))}
        </ol>
      )}
    </div>
  );
}
