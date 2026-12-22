import { describe, expect, it } from 'vitest';
import { authPage } from '@/lib/site/auth';
import { loopbackOrigins } from '@/lib/origins';
import { MIN_PASSWORD_LENGTH } from '@/lib/password';

/**
 * Two sign-in mistakes a person could hit on demo day.
 *
 * The sign-up page asked for 8 characters while the server required 12, and opening the
 * app at 127.0.0.1 instead of localhost refused every sign-in as "Invalid origin".
 */

describe('the sign-up page and the server agree on password length', () => {
  it('asks for the server minimum on sign-up', () => {
    const html = authPage('signup');
    expect(html).toContain(`minlength="${String(MIN_PASSWORD_LENGTH)}"`);
    expect(html).toContain(`At least ${String(MIN_PASSWORD_LENGTH)} characters`);
    expect(html).toContain(`pass.length<${String(MIN_PASSWORD_LENGTH)}`);
    expect(html).not.toContain('8 characters');
  });

  it('does not hold an existing password to the sign-up rule on sign-in', () => {
    expect(authPage('login')).not.toContain('minlength=');
  });
});

describe('loopbackOrigins', () => {
  it('trusts every loopback spelling of a loopback base URL, port kept', () => {
    expect(loopbackOrigins('http://localhost:3000')).toEqual([
      'http://localhost:3000',
      'http://127.0.0.1:3000',
      'http://[::1]:3000',
    ]);
    expect(loopbackOrigins('http://127.0.0.1:4000')).toContain('http://localhost:4000');
  });

  it('adds nothing for a real host', () => {
    expect(loopbackOrigins('https://agentforge.example.com')).toEqual([]);
  });
});
