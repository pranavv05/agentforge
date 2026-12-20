import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/**
 * Found by the end-to-end run: drafting a design with no model key moved the spec into
 * DESIGN_DRAFTING, then failed, and left it parked there. The refusal now comes before the
 * move, so the person stays exactly where they were.
 */

const dir = mkdtempSync(join(tmpdir(), 'agentforge-advance-'));
process.env['SDD_DB_PATH'] = join(dir, 'advance.db');

const { getDb, closeDb } = await import('@agentforge/db');
const orchestrator = await import('@agentforge/orchestrator');
const helpers = await import('../../../packages/orchestrator/test/helpers.ts');
const { advanceTo } = await import('@/lib/advance');

const saved = {
  anthropic: process.env['ANTHROPIC_API_KEY'],
  openrouter: process.env['OPENROUTER_API_KEY'],
  cassette: process.env['SDD_CASSETTE_MODE'],
  provider: process.env['SDD_PROVIDER'],
};

function setEnv(name: string, value: string | undefined): void {
  if (value === undefined) Reflect.deleteProperty(process.env, name);
  else process.env[name] = value;
}

afterEach(() => {
  setEnv('ANTHROPIC_API_KEY', saved.anthropic);
  setEnv('OPENROUTER_API_KEY', saved.openrouter);
  setEnv('SDD_CASSETTE_MODE', saved.cassette);
  setEnv('SDD_PROVIDER', saved.provider);
});

afterAll(() => {
  closeDb();
  rmSync(dir, { recursive: true, force: true });
});

describe('advanceTo without a model key', () => {
  it('refuses before moving the spec, and says what to set', () => {
    setEnv('ANTHROPIC_API_KEY', undefined);
    setEnv('OPENROUTER_API_KEY', undefined);
    setEnv('SDD_PROVIDER', undefined);
    setEnv('SDD_CASSETTE_MODE', 'off');
    const db = getDb();
    const spec = helpers.makeSpec(db);
    helpers.driveTo(db, spec.id, 'REQ_APPROVED');
    const before = orchestrator.requireSpecById(db, spec.id);

    expect(() => advanceTo(db, before, 'DESIGN_DRAFTING', 'run_test')).toThrow(/ANTHROPIC_API_KEY/);
    const after = orchestrator.requireSpecById(db, spec.id);
    expect(after.status).toBe('REQ_APPROVED');
    expect(after.version).toBe(before.version);
  });

  it('moves as before when a key is set, or recordings are replayed', () => {
    const db = getDb();
    setEnv('ANTHROPIC_API_KEY', 'sk-test-not-used');
    const a = helpers.makeSpec(db);
    helpers.driveTo(db, a.id, 'REQ_APPROVED');
    expect(
      advanceTo(db, orchestrator.requireSpecById(db, a.id), 'DESIGN_DRAFTING', 'run_a').moved,
    ).toBe(true);

    setEnv('ANTHROPIC_API_KEY', undefined);
    setEnv('SDD_CASSETTE_MODE', 'replay');
    const b = helpers.makeSpec(db);
    helpers.driveTo(db, b.id, 'REQ_APPROVED');
    expect(
      advanceTo(db, orchestrator.requireSpecById(db, b.id), 'DESIGN_DRAFTING', 'run_b').moved,
    ).toBe(true);
  });
});
