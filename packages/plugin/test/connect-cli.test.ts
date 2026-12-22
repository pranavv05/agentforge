import { describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

/**
 * `npm run connect` with a mistyped path.
 *
 * The library throws a clear message; the script used to let it escape as a Node stack
 * trace, which reads as a crash to someone who only mistyped a folder. It must print one
 * line naming the problem and exit non-zero.
 */

const root = resolve(import.meta.dirname, '../../..');
const script = join(root, 'scripts/connect.ts');

function connect(...args: string[]) {
  return spawnSync(process.execPath, ['--import', 'tsx', script, ...args], {
    cwd: root,
    encoding: 'utf8',
    env: { ...process.env, SDD_DB_PATH: join(tmpdir(), `connect-cli-${String(process.pid)}.db`) },
  });
}

describe('npm run connect with a bad path', () => {
  it('names a missing folder in one line, without a stack trace', () => {
    const result = connect('/definitely/not/here');
    expect(result.status).toBe(1);
    expect(result.stderr.trim()).toBe('connect: repository not found: /definitely/not/here');
  });

  it('names a folder that is not a git repository', () => {
    const dir = mkdtempSync(join(tmpdir(), 'connect-notgit-'));
    try {
      const result = connect(dir);
      expect(result.status).toBe(1);
      expect(result.stderr).toContain('is not a git repository');
      expect(result.stderr).not.toContain('    at ');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
