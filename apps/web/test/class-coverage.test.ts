import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

/**
 * Every class a workspace component names has a rule in the workspace stylesheet.
 *
 * The workspace's stylesheet was rewritten from scratch once, and the rewrite left four
 * class names in components with no rule behind them — an error note with no spacing, a
 * question node styled as nothing in particular. None of that fails a build or a type
 * check; a class that matches nothing is valid HTML and valid CSS. This suite makes it a
 * failure.
 *
 * How it reads components, stated so its limits are plain: it takes every `className`
 * written as a string literal, a template literal or an expression containing string
 * literals. A token that is wholly an interpolation (`${className}`) is skipped, since it
 * is checked where the string is written. A token with an interpolated suffix
 * (`badge--${verdict}`) passes if some selector starts with its static prefix — it cannot
 * know which suffixes are reachable, so a missing modifier for one verdict is not caught.
 */

const WEB = join(import.meta.dirname, '..');

const css = readFileSync(join(WEB, 'app', '(workspace)', 'workspace.css'), 'utf8').replace(
  /\/\*[\s\S]*?\*\//g,
  '',
);

/** Every class name that appears in a selector. */
const defined = new Set([...css.matchAll(/\.(-?[_a-zA-Z][\w-]*)/g)].map((m) => m[1] ?? ''));

function tsxUnder(dir: string): string[] {
  const out: string[] = [];
  const walk = (current: string): void => {
    for (const entry of readdirSync(current)) {
      const path = join(current, entry);
      if (statSync(path).isDirectory()) walk(path);
      else if (entry.endsWith('.tsx')) out.push(path);
    }
  };
  walk(join(WEB, dir));
  return out;
}

const HOLE = '\u0000';

/** The class tokens of one file, with interpolations replaced by a marker. */
function classTokens(source: string): string[] {
  const tokens: string[] = [];
  const attr = /className=(?:"([^"]*)"|\{`([^`]*)`\}|\{'([^']*)'\}|\{([^}]*)\})/g;

  for (const match of source.matchAll(attr)) {
    // An expression's class names can only be in its string literals.
    const text =
      match[1] ??
      match[2] ??
      match[3] ??
      [...(match[4] ?? '').matchAll(/'([^']*)'|"([^"]*)"|`([^`]*)`/g)]
        .map((m) => m[1] ?? m[2] ?? m[3] ?? '')
        .join(' ');
    for (const token of text.replace(/\$\{[^}]*\}/g, HOLE).split(/\s+/)) {
      if (token.length > 0 && token !== HOLE) tokens.push(token);
    }
  }
  return tokens;
}

function isDefined(token: string): boolean {
  const hole = token.indexOf(HOLE);
  if (hole === -1) return defined.has(token);
  const prefix = token.slice(0, hole);
  // A token that starts with an interpolation names nothing checkable here.
  if (prefix.length === 0) return true;
  return [...defined].some((name) => name.startsWith(prefix));
}

describe('workspace class names', () => {
  const files = [...tsxUnder('components/workspace'), ...tsxUnder('app/(workspace)')];

  it('reads the components it means to', () => {
    // A path typo would make the check below pass over nothing.
    expect(files.length).toBeGreaterThan(20);
    expect(defined.size).toBeGreaterThan(200);
  });

  it('every class a component uses has a rule in workspace.css', () => {
    const missing = files.flatMap((file) =>
      classTokens(readFileSync(file, 'utf8'))
        .filter((token) => !isDefined(token))
        .map((token) => `${relative(WEB, file)}: ${token.replace(HOLE, '*')}`),
    );

    expect(missing, 'add a rule for it, or stop using the class').toEqual([]);
  });

  it('the reader is not vacuous', () => {
    const tokens = classTokens(
      'className="a b" className={`c c--${x}${y ? " is-on" : ""}`} className={on ? \'d\' : "e"}',
    );
    expect(tokens).toContain('a');
    expect(tokens).toContain('c');
    expect(tokens).toContain(`c--${HOLE}${HOLE}`);
    expect(tokens).toContain('d');
    expect(tokens).toContain('e');
    expect(isDefined('certainly-not-a-real-class')).toBe(false);
    expect(isDefined('composer')).toBe(true);
    expect(isDefined(`badge--${HOLE}`)).toBe(true);
  });
});
