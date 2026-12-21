import { describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { SpecState } from '@agentforge/contract';
import {
  MAX_RESULTS,
  buildCommands,
  filterCommands,
  groupResults,
  moveIndex,
  viewsFor,
  type PaletteSpec,
} from '@/components/workspace/palette-model';
import { effectiveTheme, oppositeTheme, isThemeChoice } from '@/components/workspace/theme';

// The palette navigates with the app router; on the server render there is none.
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn() }),
  usePathname: () => '/workspace',
  useParams: () => ({}),
}));

const { CommandPalette } = await import('@/components/workspace/command-palette');

/**
 * The command palette: which commands exist, how a query narrows them, how the arrows
 * move, and the accessibility structure of the dialog itself.
 */

const spec = (id: string, title: string, status: SpecState, mode = 'greenfield'): PaletteSpec => ({
  id,
  title,
  status,
  mode: mode === 'brownfield' ? 'brownfield' : 'greenfield',
});

const SPECS: readonly PaletteSpec[] = [
  spec('spec_a', 'Invoice numbering series', 'READY_FOR_IMPLEMENTATION'),
  spec('spec_b', 'Add TDS deduction to payouts', 'CONTEXT_READY', 'brownfield'),
  spec('spec_c', 'GST invoice export', 'REQ_AWAITING_APPROVAL'),
];

describe('which views a spec offers', () => {
  it('offers the audit log and the trace from the first moment', () => {
    expect(viewsFor('CREATED', 'greenfield')).toEqual(['audit', 'trace']);
  });

  it('offers a document only once its gate has been reached', () => {
    expect(viewsFor('REQ_AWAITING_APPROVAL', 'greenfield')).toEqual([
      'requirements',
      'audit',
      'trace',
    ]);
    expect(viewsFor('READY_FOR_IMPLEMENTATION', 'greenfield')).toEqual([
      'requirements',
      'design',
      'tasks',
      'gate',
      'audit',
      'trace',
    ]);
  });

  it('offers context only for an existing repository that has been scanned', () => {
    expect(viewsFor('CONTEXT_READY', 'brownfield')).toContain('context');
    expect(viewsFor('CONTEXT_SCANNING', 'brownfield')).not.toContain('context');
    expect(viewsFor('DONE', 'greenfield')).not.toContain('context');
  });

  it('offers a failed spec only what always exists', () => {
    expect(viewsFor('FAILED', 'brownfield')).toEqual(['audit', 'trace']);
  });
});

describe('the commands', () => {
  const commands = buildCommands(SPECS, 'spec_a');

  it('lists the open spec’s views under “This spec”, linking to its pane', () => {
    const mine = commands.filter((c) => c.group === 'This spec');
    expect(mine.map((c) => c.label)).toEqual([
      'Requirements',
      'Design',
      'Tasks',
      'Gate record',
      'Audit log',
      'Trace matrix',
    ]);
    expect(mine.find((c) => c.label === 'Audit log')?.action).toEqual({
      type: 'navigate',
      href: '/workspace/spec_a?doc=audit',
    });
  });

  it('has an overview, a new spec, every spec and the theme toggle', () => {
    const hrefs = commands.flatMap((c) => (c.action.type === 'navigate' ? [c.action.href] : []));
    expect(hrefs).toContain('/workspace');
    expect(hrefs).toContain('/workspace/new');
    for (const s of SPECS) expect(hrefs).toContain(`/workspace/${s.id}`);
    expect(commands.some((c) => c.action.type === 'theme')).toBe(true);
  });

  it('has unique ids, because they become option ids in the DOM', () => {
    const ids = commands.map((c) => c.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('keeps other specs’ documents out of the empty palette', () => {
    const shown = filterCommands(commands, '');
    expect(shown.some((c) => c.group === 'Documents')).toBe(false);
    expect(shown.some((c) => c.group === 'This spec')).toBe(true);
  });

  it('has no “This spec” group when no spec is open', () => {
    expect(buildCommands(SPECS, null).some((c) => c.group === 'This spec')).toBe(false);
  });
});

describe('filtering', () => {
  const commands = buildCommands(SPECS, 'spec_a');

  it('finds another spec’s document by its words and the spec’s title', () => {
    const found = filterCommands(commands, 'gst requirements');
    expect(found.map((c) => c.action)).toContainEqual({
      type: 'navigate',
      href: '/workspace/spec_c?doc=requirements',
    });
    // Nothing from a spec whose title does not match.
    expect(found.every((c) => c.label.includes('GST') || (c.hint ?? '').includes('GST'))).toBe(
      true,
    );
  });

  it('matches keywords a label does not contain', () => {
    expect(filterCommands(commands, 'dark').map((c) => c.label)).toContain('Toggle theme');
    expect(filterCommands(commands, 'history').map((c) => c.label)).toContain('Audit log');
  });

  it('ranks a label that starts with the query first within its group', () => {
    const found = filterCommands(commands, 'invoice');
    const specs = found.filter((c) => c.group === 'Specs').map((c) => c.label);
    expect(specs[0]).toBe('Invoice numbering series');
  });

  it('returns nothing for a query nothing contains', () => {
    expect(filterCommands(commands, 'zzzz-nothing')).toEqual([]);
  });

  it('never lists more than the cap', () => {
    const many = Array.from({ length: 30 }, (_, i) =>
      spec(`spec_${String(i)}`, `Spec ${String(i)}`, 'DONE'),
    );
    expect(filterCommands(buildCommands(many, null), 'spec').length).toBe(MAX_RESULTS);
  });

  it('groups results without reordering them, keeping each one’s flat index', () => {
    const results = filterCommands(commands, '');
    const groups = groupResults(results);
    expect(groups.flatMap((g) => g.items.map((i) => i.index))).toEqual(
      results.map((_, index) => index),
    );
    expect(groups.map((g) => g.group)).toEqual(['Go to', 'This spec', 'Specs', 'Preferences']);
  });
});

describe('the highlight', () => {
  it('wraps at both ends and jumps with Home and End', () => {
    expect(moveIndex(0, 4, 'ArrowUp')).toBe(3);
    expect(moveIndex(3, 4, 'ArrowDown')).toBe(0);
    expect(moveIndex(2, 4, 'Home')).toBe(0);
    expect(moveIndex(0, 4, 'End')).toBe(3);
    expect(moveIndex(1, 4, 'a')).toBe(1);
    expect(moveIndex(5, 0, 'ArrowDown')).toBe(0);
  });
});

describe('the theme toggle command', () => {
  it('flips what is on screen, whatever the stored choice', () => {
    expect(oppositeTheme('system', true)).toBe('light');
    expect(oppositeTheme('system', false)).toBe('dark');
    expect(oppositeTheme('dark', false)).toBe('light');
    expect(effectiveTheme('light', true)).toBe('light');
    expect(isThemeChoice('sepia')).toBe(false);
  });
});

describe('the palette dialog', () => {
  const html = renderToStaticMarkup(
    createElement(CommandPalette, {
      open: false,
      onClose: () => undefined,
      specs: SPECS,
      currentId: 'spec_a',
    }),
  );

  it('is a native dialog with a name, so the browser makes the page behind it inert', () => {
    expect(html).toMatch(/<dialog[^>]*class="palette"/);
    expect(html).toContain('aria-label="Command palette"');
  });

  it('follows the combobox pattern: a combobox that controls a listbox', () => {
    const controls = /role="combobox"[^>]*aria-controls="([^"]+)"/.exec(html)?.[1];
    expect(controls).toBeDefined();
    expect(html).toContain(`id="${String(controls)}" role="listbox"`);
    expect(html).toContain('aria-activedescendant=');
  });

  it('labels each group by its heading, and marks exactly one option selected', () => {
    expect(html).toMatch(/role="group" aria-labelledby="[^"]+"/);
    expect(html.match(/aria-selected="true"/g)).toHaveLength(1);
    expect(html).toContain('This spec');
  });

  it('points aria-activedescendant at a real option', () => {
    const active = /aria-activedescendant="([^"]+)"/.exec(html)?.[1];
    expect(html).toContain(`id="${String(active)}" role="option"`);
  });
});
