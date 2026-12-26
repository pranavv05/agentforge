import { describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  allowedRepoRoots,
  assertRepoPathAllowed,
  checkoutParent,
  containingRoot,
  createSpec,
} from '../src/index.ts';
import { HUMAN, makeTestDb } from './helpers.ts';

/**
 * Where a brownfield spec may point.
 *
 * The Context Agent quotes lines from every file under repo_path onto the reviewer's
 * screen, so a spec pointed at /etc or ~/.ssh would have shown them. These pin the rule:
 * strictly inside an allowed root, no hidden folder on the way, symlinks followed first.
 */

describe('allowedRepoRoots', () => {
  it('defaults to home, temp, and the folder holding this checkout', () => {
    const roots = allowedRepoRoots({});
    expect(roots).toContain(realpathSync(homedir()));
    expect(roots).toContain(realpathSync(tmpdir()));
    const parent = checkoutParent();
    expect(parent).not.toBeNull();
    expect(roots).toContain(realpathSync(parent ?? '/'));
  });

  it('finds no checkout from a folder outside one', () => {
    expect(checkoutParent('/')).toBeNull();
  });

  it('reads a comma-separated list and refuses a relative entry', () => {
    expect(allowedRepoRoots({ SDD_REPO_ROOTS: '/srv/repos, /opt/code' })).toEqual([
      '/srv/repos',
      '/opt/code',
    ]);
    expect(() => allowedRepoRoots({ SDD_REPO_ROOTS: 'repos' })).toThrow(/absolute/);
  });
});

describe('containingRoot', () => {
  const roots = ['/srv/repos'];
  it('accepts a folder strictly inside a root', () => {
    expect(containingRoot('/srv/repos/billing', roots)).toBe('/srv/repos');
  });
  it('refuses the root itself, a sibling, and anything outside', () => {
    expect(containingRoot('/srv/repos', roots)).toBeNull();
    expect(containingRoot('/srv/repos-old/x', roots)).toBeNull();
    expect(containingRoot('/etc', roots)).toBeNull();
  });
  it('refuses a hidden folder anywhere below the root', () => {
    expect(containingRoot('/srv/repos/.ssh', roots)).toBeNull();
    expect(containingRoot('/srv/repos/app/.config/x', roots)).toBeNull();
  });
});

describe('assertRepoPathAllowed', () => {
  it('follows a symlink before deciding, so a link cannot point outside', () => {
    const root = mkdtempSync(join(tmpdir(), 'roots-'));
    try {
      const repo = join(root, 'repo');
      mkdirSync(repo);
      symlinkSync('/etc', join(root, 'sneaky'));
      const env = { SDD_REPO_ROOTS: root };
      expect(assertRepoPathAllowed(repo, env)).toContain('repo');
      expect(() => assertRepoPathAllowed(join(root, 'sneaky'), env)).toThrow(/outside the allowed/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe('createSpec with a brownfield path', () => {
  it('refuses /etc with a message that says how to allow a folder', () => {
    const { db, cleanup } = makeTestDb();
    try {
      expect(() =>
        createSpec(db, {
          title: 'x',
          description: 'x',
          mode: 'brownfield',
          repo_path: '/etc',
          actor: HUMAN,
        }),
      ).toThrow(/SDD_REPO_ROOTS/);
    } finally {
      cleanup();
    }
  });
});
