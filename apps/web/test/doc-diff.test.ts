import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { DocDiff, diffTotals } from '@/components/workspace/doc-diff';
import { diffLines } from '@/lib/diff';

/**
 * The changes view in the document pane.
 *
 * What it has to get right is small and checkable: the counts in the summary match the
 * lines shown, an added line and a removed line are told apart without colour, and an
 * unchanged document says so rather than rendering an empty box.
 */

const before = '# Requirements\n\nREQ-1 The system shall export JSON.\nREQ-2 Keep logs.\n';
const after =
  '# Requirements\n\nREQ-1 The system shall export JSON.\nREQ-2 Keep audit logs.\nREQ-3 Refuse a missing GSTIN.\n';

const render = (from: string, to: string): string =>
  renderToStaticMarkup(
    createElement(DocDiff, {
      fromVersion: 1,
      toVersion: 2,
      fromHash: 'a'.repeat(64),
      toHash: 'b'.repeat(64),
      hunks: diffLines(from, to),
    }),
  );

describe('the changes view', () => {
  it('counts what it shows', () => {
    expect(diffTotals(diffLines(before, after))).toEqual({ added: 2, removed: 1 });
  });

  it('marks additions and removals with elements and words, not only colour', () => {
    const html = render(before, after);

    expect(html).toContain('<ins class="diff__text">REQ-3 Refuse a missing GSTIN.</ins>');
    expect(html).toContain('<del class="diff__text">REQ-2 Keep logs.</del>');
    expect(html).toContain('Added: ');
    expect(html).toContain('Removed: ');
    expect(html).toContain('2 lines added, 1 line removed');
  });

  it('names both versions by the hash their approval would bind to', () => {
    const html = render(before, after);

    expect(html).toContain('aaaaaaaaaaaa');
    expect(html).toContain('bbbbbbbbbbbb');
    expect(html).not.toContain('a'.repeat(13));
  });

  it('numbers lines from where each hunk starts on each side', () => {
    const html = render(before, after);
    // The first changed line (REQ-2) is line 4 on both sides.
    expect(html).toMatch(
      /aria-hidden="true">4<\/span><span class="diff__no" aria-hidden="true"><\/span>/,
    );
  });

  it('says so when nothing changed', () => {
    expect(render(before, before)).toContain('No change in the rendered document.');
  });
});
