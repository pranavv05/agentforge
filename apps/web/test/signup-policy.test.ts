import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/**
 * Who may create an account.
 *
 * Every account can approve a spec, so open sign-up meant anyone who could reach the
 * server could approve. The rule is unit-tested, then driven through the real Better
 * Auth sign-up endpoint on a fresh database.
 */

const dir = mkdtempSync(join(tmpdir(), 'agentforge-signup-'));
process.env['SDD_DB_PATH'] = join(dir, 'signup.db');
process.env['BETTER_AUTH_SECRET'] ??= 'signup-test-secret-0123456789abcdefghijklmnop';

const { signUpDecision, allowedEmails, INVITE_ONLY_MESSAGE } = await import('@/lib/signup-policy');
const { getAuth } = await import('@/lib/auth');
const { closeDb } = await import('@agentforge/db');

afterAll(() => {
  closeDb();
  rmSync(dir, { recursive: true, force: true });
});

afterEach(() => {
  delete process.env['SDD_SIGNUP'];
  delete process.env['SDD_ALLOWED_EMAILS'];
});

describe('signUpDecision', () => {
  const decide = (email: string, existingUsers: number, env: Record<string, string> = {}) =>
    signUpDecision({ email, existingUsers, env });

  it('lets the first account in, so a fresh install has an owner', () => {
    expect(decide('owner@x.dev', 0)).toEqual({ allowed: true, why: 'first-account' });
  });

  it('refuses everyone after that unless invited', () => {
    expect(decide('stranger@x.dev', 1)).toEqual({ allowed: false, message: INVITE_ONLY_MESSAGE });
  });

  it('admits an invited address or a whole invited domain, ignoring case and spaces', () => {
    const env = { SDD_ALLOWED_EMAILS: ' Shuraim@Team.dev , @ruas.ac.in ' };
    expect(decide('shuraim@team.dev', 3, env)).toMatchObject({ allowed: true, why: 'invited' });
    expect(decide('Tejas@RUAS.ac.in', 3, env)).toMatchObject({ allowed: true });
    expect(decide('tejas@evil-ruas.ac.in', 3, env)).toMatchObject({ allowed: false });
    expect(decide('team.dev@other.dev', 3, env)).toMatchObject({ allowed: false });
  });

  it('opens sign-up only when told to in so many words', () => {
    expect(decide('a@x.dev', 5, { SDD_SIGNUP: 'open' })).toMatchObject({ allowed: true });
    expect(decide('a@x.dev', 5, { SDD_SIGNUP: 'yes' })).toMatchObject({ allowed: false });
  });

  it('parses the allow-list without empty entries', () => {
    expect(allowedEmails('a@x.dev,, ,@y.dev')).toEqual(['a@x.dev', '@y.dev']);
    expect(allowedEmails(undefined)).toEqual([]);
  });
});

describe('the real sign-up endpoint', () => {
  const signUp = (email: string) =>
    getAuth().api.signUpEmail({
      body: { email, password: 'signup-test-password-long', name: 'Test' },
      asResponse: true,
    });

  it('creates the owner, then refuses a stranger with the invite-only message', async () => {
    expect((await signUp('owner@x.dev')).status).toBe(200);

    const refused = await signUp('stranger@x.dev');
    expect(refused.status).toBe(403);
    expect(await refused.text()).toContain('invite-only');
  });

  it('admits an invited address', async () => {
    process.env['SDD_ALLOWED_EMAILS'] = 'teammate@x.dev';
    expect((await signUp('teammate@x.dev')).status).toBe(200);
  });
});
