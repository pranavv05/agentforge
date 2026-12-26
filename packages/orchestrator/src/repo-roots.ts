import { ValidationError } from '@agentforge/contract';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';

/**
 * Where a brownfield spec's repository may live.
 *
 * The Context Agent reads every file under a spec's repo_path and quotes lines from them
 * into claims a reviewer sees. Any directory used to be accepted, so a spec pointed at
 * /etc or a home directory would have put those files on screen. Now the path must sit
 * strictly inside an allowed root, with no hidden directory (.ssh, .aws, .config) on the
 * way down.
 *
 * Roots come from `SDD_REPO_ROOTS` (comma-separated absolute directories). Unset, they
 * are the user's home directory, the system temp directory, and the folder that holds
 * this AgentForge checkout, which is where its sibling repositories normally live (and
 * covers a checkout outside home, such as /workspaces or /srv).
 */

/** The folder holding the AgentForge checkout the process runs from, if there is one. */
export function checkoutParent(from: string = process.cwd()): string | null {
  let dir = resolve(from);
  for (;;) {
    const manifest = join(dir, 'package.json');
    if (existsSync(manifest)) {
      try {
        const parsed = JSON.parse(readFileSync(manifest, 'utf8')) as { name?: unknown };
        if (parsed.name === 'agentforge') return dirname(dir);
      } catch {
        // An unreadable manifest is not the checkout; keep walking up.
      }
    }
    const parent = dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

export function allowedRepoRoots(
  env: Readonly<Record<string, string | undefined>> = process.env,
): readonly string[] {
  const raw = env['SDD_REPO_ROOTS'];
  const listed =
    raw === undefined || raw.trim() === ''
      ? [homedir(), tmpdir(), ...[checkoutParent()].filter((d): d is string => d !== null)]
      : raw
          .split(',')
          .map((entry) => entry.trim())
          .filter((entry) => entry.length > 0);
  const roots = listed.map((root) => {
    if (!isAbsolute(root)) {
      throw new ValidationError(`SDD_REPO_ROOTS entries must be absolute paths: ${root}`);
    }
    try {
      return realpathSync(root);
    } catch {
      return resolve(root);
    }
  });
  return [...new Set(roots)];
}

/** The root a resolved path sits strictly inside, with no hidden segment below it. */
export function containingRoot(path: string, roots: readonly string[]): string | null {
  for (const root of roots) {
    const rel = relative(root, path);
    if (rel === '' || rel.startsWith('..') || isAbsolute(rel)) continue;
    if (rel.split(sep).some((segment) => segment.startsWith('.'))) continue;
    return root;
  }
  return null;
}

/** Throws unless the real path of `resolved` is inside an allowed root. */
export function assertRepoPathAllowed(
  resolved: string,
  env: Readonly<Record<string, string | undefined>> = process.env,
): string {
  // Symlinks are followed first, so a link in an allowed folder cannot point outside it.
  const real = realpathSync(resolved);
  const roots = allowedRepoRoots(env);
  if (containingRoot(real, roots) === null) {
    throw new ValidationError(
      `repo_path is outside the allowed repository folders: ${real}. Allowed: ` +
        `${roots.join(', ')}. Hidden folders are never allowed. Set SDD_REPO_ROOTS to add one.`,
      { repo_path: real, allowed_roots: roots },
    );
  }
  return real;
}
