import type { DiffHunk } from '@/lib/diff';

/**
 * What changed between two versions of a document.
 *
 * The reason a second version exists is almost always that someone asked for changes, and
 * the question they come back with is "did it do what I asked?" Rereading sixteen
 * requirements to find two edits is how a reviewer approves something they did not
 * check, so the pane offers the change itself.
 *
 * The diff is of the rendered markdown, which is a pure function of the stored payload,
 * so it is exactly the change that moved the content hash and invalidated any earlier
 * approval. It is computed on the server by the same function the diff route uses.
 *
 * Colour here is deliberately *not* green and red. In this interface green and red mean
 * that code passed or refused something, and a model rewriting a sentence is neither.
 * Added lines take the accent wash (new, read this), removed lines are struck through in
 * grey, and a sign in the gutter carries the meaning for anyone who cannot see either.
 */

export interface DocDiffProps {
  readonly fromVersion: number;
  readonly toVersion: number;
  readonly fromHash: string;
  readonly toHash: string;
  readonly hunks: readonly DiffHunk[];
}

/** Totals for the summary line. Exported for tests. */
export function diffTotals(hunks: readonly DiffHunk[]): { added: number; removed: number } {
  let added = 0;
  let removed = 0;
  for (const hunk of hunks) {
    for (const line of hunk.lines) {
      if (line.op === 'add') added += 1;
      else if (line.op === 'remove') removed += 1;
    }
  }
  return { added, removed };
}

const plural = (n: number, word: string): string => `${String(n)} ${word}${n === 1 ? '' : 's'}`;

function Hunk({ hunk }: { hunk: DiffHunk }) {
  let from = hunk.from_start;
  let to = hunk.to_start;

  return (
    <div className="diff__hunk">
      <p className="diff__range">
        <code>
          @@ −{hunk.from_start},{hunk.from_lines} +{hunk.to_start},{hunk.to_lines} @@
        </code>
      </p>
      <ol className="diff__lines">
        {hunk.lines.map((line, index) => {
          const fromNo = line.op === 'add' ? null : from;
          const toNo = line.op === 'remove' ? null : to;
          if (line.op !== 'add') from += 1;
          if (line.op !== 'remove') to += 1;

          return (
            <li className={`diff__line diff__line--${line.op}`} key={`${String(index)}-${line.op}`}>
              <span className="diff__no" aria-hidden="true">
                {fromNo ?? ''}
              </span>
              <span className="diff__no" aria-hidden="true">
                {toNo ?? ''}
              </span>
              <span className="diff__sign" aria-hidden="true">
                {line.op === 'add' ? '+' : line.op === 'remove' ? '−' : ''}
              </span>
              {line.op !== 'context' && (
                <span className="visually-hidden">
                  {line.op === 'add' ? 'Added: ' : 'Removed: '}
                </span>
              )}
              {line.op === 'remove' ? (
                <del className="diff__text">{line.text}</del>
              ) : line.op === 'add' ? (
                <ins className="diff__text">{line.text}</ins>
              ) : (
                <span className="diff__text">{line.text}</span>
              )}
            </li>
          );
        })}
      </ol>
    </div>
  );
}

export function DocDiff({ fromVersion, toVersion, fromHash, toHash, hunks }: DocDiffProps) {
  const { added, removed } = diffTotals(hunks);

  return (
    <section
      className="diff"
      aria-label={`Changes from v${String(fromVersion)} to v${String(toVersion)}`}
    >
      <header className="diff__head">
        <p className="diff__sum">
          {hunks.length === 0 ? (
            'No change in the rendered document.'
          ) : (
            <>
              <span className="diff__add tabular">+{added}</span>{' '}
              <span className="diff__del tabular">−{removed}</span>{' '}
              <span className="visually-hidden">
                ({plural(added, 'line')} added, {plural(removed, 'line')} removed){' '}
              </span>
              in {plural(hunks.length, 'place')}
            </>
          )}
        </p>
        <p className="diff__between">
          v{fromVersion} <code>{fromHash.slice(0, 12)}</code>
          <span aria-hidden="true"> → </span>
          <span className="visually-hidden"> to </span>v{toVersion}{' '}
          <code>{toHash.slice(0, 12)}</code>
        </p>
      </header>

      {hunks.map((hunk) => (
        <Hunk hunk={hunk} key={`${String(hunk.from_start)}-${String(hunk.to_start)}`} />
      ))}
    </section>
  );
}
