import type { TeamRole } from '@agentforge/contract';
/**
 * Who may create an account.
 *
 * Every account can approve documents, so an open sign-up page meant anyone who could
 * reach the server could approve a spec. Sign-up is now invite-only by default:
 *
 * - the first account on an empty database is always allowed, so a fresh install has an
 *   owner without any setup;
 * - after that, only addresses in `SDD_ALLOWED_EMAILS` may sign up. An entry is a full
 *   address (`asha@example.com`) or a whole domain (`@example.com`);
 * - `SDD_SIGNUP=open` restores open sign-up, for a local demo or the end-to-end suite.
 *
 * Pure, so the rule is tested without a database or a request.
 */

export interface SignUpPolicyInput {
  readonly email: string;
  readonly existingUsers: number;
  readonly env: Readonly<Record<string, string | undefined>>;
}

/**
 * The role a new account starts with.
 *
 * The first account runs the server, so it is the owner. An address on the invite list
 * was chosen by that owner, so it can do the work and approve. Anyone who got in only
 * because sign-up is open can read and nothing more until an owner promotes them: an
 * open door should not also be a key to the approval gate.
 */
export type SignUpDecision =
  | {
      readonly allowed: true;
      readonly why: 'open' | 'first-account' | 'invited';
      readonly role: TeamRole;
    }
  | { readonly allowed: false; readonly message: string };

export const INVITE_ONLY_MESSAGE =
  'Sign-up is invite-only on this AgentForge server. Ask its owner to add your email ' +
  'address to SDD_ALLOWED_EMAILS.';

export function allowedEmails(raw: string | undefined): readonly string[] {
  return (raw ?? '')
    .split(',')
    .map((entry) => entry.trim().toLowerCase())
    .filter((entry) => entry.length > 0);
}

export function signUpDecision(input: SignUpPolicyInput): SignUpDecision {
  // First, even before open sign-up: whoever sets the server up must be able to run it.
  if (input.existingUsers === 0) return { allowed: true, why: 'first-account', role: 'owner' };

  const email = input.email.trim().toLowerCase();
  const at = email.lastIndexOf('@');
  const domain = at === -1 ? null : email.slice(at);
  const invited = allowedEmails(input.env['SDD_ALLOWED_EMAILS']).some((entry) =>
    entry.startsWith('@') ? entry === domain : entry === email,
  );
  if (invited) return { allowed: true, why: 'invited', role: 'reviewer' };
  if ((input.env['SDD_SIGNUP'] ?? '').trim().toLowerCase() === 'open') {
    return { allowed: true, why: 'open', role: 'viewer' };
  }
  return { allowed: false, message: INVITE_ONLY_MESSAGE };
}
