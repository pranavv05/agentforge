import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * The workspace's design tokens, checked as data.
 *
 * Contrast cannot be judged without a browser in general, but a token system makes the
 * important part of it arithmetic: every text colour in the workspace is a token, every
 * surface is a token, so the WCAG ratio of each pairing the stylesheet actually uses can
 * be computed from the hex values here. That is what this suite does, for both themes.
 * It cannot see a one-off colour written into a rule — which is why a second test fails
 * the build on any `var(--x)` that is not a defined token, and the stylesheet has no
 * literal colours outside the token blocks except shadows and the scrim.
 *
 * It does not prove the rendered page passes an audit. It proves the palette cannot be
 * the reason it fails.
 */

const css = readFileSync(
  join(import.meta.dirname, '..', 'app', '(workspace)', 'workspace.css'),
  'utf8',
);

/** The declarations of the first block whose selector line matches. */
function block(selector: RegExp): Map<string, string> {
  const match = selector.exec(css);
  if (match === null) throw new Error(`no block matching ${String(selector)}`);
  const start = css.indexOf('{', match.index) + 1;
  const end = css.indexOf('}', start);
  const tokens = new Map<string, string>();
  for (const m of css.slice(start, end).matchAll(/(--[a-z0-9-]+):\s*([^;]+);/g)) {
    tokens.set(m[1] ?? '', (m[2] ?? '').trim());
  }
  return tokens;
}

const light = block(/^\.ws \{/m);
const darkMedia = block(/:root:not\(\[data-theme='light'\]\) \.ws \{/);
const darkChosen = block(/^:root\[data-theme='dark'\] \.ws \{/m);
const dark = new Map([...light, ...darkChosen]);

function luminance(hex: string): number {
  const value = hex.replace('#', '');
  const channels = [0, 2, 4].map((i) => Number.parseInt(value.slice(i, i + 2), 16) / 255);
  const [r = 0, g = 0, b = 0] = channels.map((c) =>
    c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4,
  );
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function ratio(theme: Map<string, string>, fg: string, bg: string): number {
  const a = theme.get(fg);
  const b = theme.get(bg);
  if (a === undefined || b === undefined) throw new Error(`missing token ${fg} or ${bg}`);
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return ((hi ?? 0) + 0.05) / ((lo ?? 0) + 0.05);
}

/** Text tokens and every surface the stylesheet sets each one on. */
const TEXT_PAIRS: readonly (readonly [string, readonly string[]])[] = [
  ['--fg', ['--bg', '--bg-rail', '--bg-panel', '--bg-sunken', '--bg-hover', '--bg-active']],
  ['--fg-2', ['--bg', '--bg-rail', '--bg-panel', '--bg-sunken', '--bg-hover', '--bg-active']],
  ['--fg-3', ['--bg', '--bg-rail', '--bg-panel', '--bg-sunken', '--bg-hover', '--bg-active']],
  ['--fg-4', ['--bg', '--bg-rail', '--bg-panel', '--bg-sunken', '--bg-hover']],
  ['--accent-fg', ['--bg', '--bg-panel', '--bg-sunken', '--accent-wash']],
  ['--on-accent', ['--accent', '--accent-hover']],
  ['--pass', ['--bg', '--bg-panel', '--bg-sunken', '--pass-wash']],
  ['--fail', ['--bg', '--bg-panel', '--fail-wash']],
  ['--warn', ['--bg', '--bg-panel', '--bg-rail', '--warn-wash']],
];

describe('the workspace palette', () => {
  it('declares the same dark palette for "system prefers dark" and "chose dark"', () => {
    // Written twice because CSS cannot share a block between a media query and a
    // selector. If they drift, the theme depends on how a reader arrived at it.
    expect(Object.fromEntries(darkMedia)).toEqual(Object.fromEntries(darkChosen));
  });

  it('gives dark a value for every colour token light has', () => {
    const colours = [...light].filter(([, value]) => value.startsWith('#')).map(([key]) => key);
    for (const key of colours) expect(darkChosen.has(key), key).toBe(true);
  });

  for (const [name, theme] of [
    ['light', light],
    ['dark', dark],
  ] as const) {
    it(`${name}: every text token meets WCAG AA (4.5:1) on the surfaces it is used on`, () => {
      for (const [fg, surfaces] of TEXT_PAIRS) {
        for (const bg of surfaces) {
          expect(ratio(theme, fg, bg), `${fg} on ${bg}`).toBeGreaterThanOrEqual(4.5);
        }
      }
    });

    it(`${name}: verdict glyphs read against the page and their own ink (3:1)`, () => {
      for (const verdict of ['--pass', '--fail', '--warn']) {
        expect(ratio(theme, verdict, '--bg'), `${verdict} on --bg`).toBeGreaterThanOrEqual(3);
        expect(ratio(theme, '--glyph-ink', verdict), `ink on ${verdict}`).toBeGreaterThanOrEqual(3);
      }
      expect(ratio(theme, '--none', '--bg-panel')).toBeGreaterThanOrEqual(3);
      expect(ratio(theme, '--focus', '--bg')).toBeGreaterThanOrEqual(3);
    });
  }
});

describe('the workspace stylesheet', () => {
  it('uses no custom property it does not define', () => {
    const used = new Set([...css.matchAll(/var\((--[a-z0-9-]+)/g)].map((m) => m[1] ?? ''));
    const missing = [...used].filter((name) => !light.has(name));
    expect(missing).toEqual([]);
  });

  it('writes no literal hex colour outside the token blocks', () => {
    const tokenBlocks = [
      /^\.ws \{/m,
      /:root:not\(\[data-theme='light'\]\) \.ws \{/,
      /^:root\[data-theme='dark'\] \.ws \{/m,
    ];
    let rest = css;
    for (const selector of tokenBlocks) {
      const match = selector.exec(rest);
      if (match === null) continue;
      const end = rest.indexOf('}', match.index);
      rest = rest.slice(0, match.index) + rest.slice(end + 1);
    }
    expect(rest.match(/#[0-9a-f]{3,8}\b/gi) ?? []).toEqual([]);
  });
});
