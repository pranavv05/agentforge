import { ValidationError } from '@agentforge/contract';

/**
 * Path globs for a spec lock's `scope.allow`.
 *
 * Small on purpose: `**` matches any number of directories, `*` anything but a slash,
 * `?` one character. Paths are repository-relative with forward slashes, as git prints
 * them, so no platform matching rules apply.
 */

/** Refuses a glob that could reach outside the repository or into `.agentforge/`. */
export function assertSafeGlob(glob: string): string {
  const trimmed = glob.trim();
  const segments = trimmed.split('/');
  if (
    trimmed.length === 0 ||
    trimmed.startsWith('/') ||
    trimmed.includes('\\') ||
    trimmed.includes('\0') ||
    segments.includes('..') ||
    segments[0] === '.agentforge' ||
    trimmed === '**' ||
    trimmed === '*'
  ) {
    throw new ValidationError(
      `"${glob}" is not an allowed scope path: use a repository-relative glob such as ` +
        "src/billing/** or package.json, outside .agentforge/, and narrower than '**'",
      { glob },
    );
  }
  return trimmed;
}

export function globToRegExp(glob: string): RegExp {
  let out = '';
  for (let i = 0; i < glob.length; i += 1) {
    const c = glob.charAt(i);
    if (c === '*' && glob.charAt(i + 1) === '*') {
      if (glob.charAt(i + 2) === '/') {
        out += '(?:.*/)?';
        i += 2;
      } else {
        out += '.*';
        i += 1;
      }
    } else if (c === '*') out += '[^/]*';
    else if (c === '?') out += '[^/]';
    else out += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${out}$`);
}

export function matchesAny(path: string, globs: readonly string[]): string | null {
  for (const glob of globs) if (globToRegExp(glob).test(path)) return glob;
  return null;
}
