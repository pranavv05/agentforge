/**
 * Team roles: who may do what on one AgentForge server.
 *
 * Until this existed, every account could approve, so the only thing standing between a
 * stranger and a released spec was who could sign up. That is fine for one person on a
 * laptop and wrong for a server other people can reach. Roles make the approval gate
 * mean "a person this team trusts approved it", not "someone with an account did".
 *
 * Three roles, no more. Each one is a sentence a team lead can say out loud:
 *
 * - `owner` runs the server: everything a reviewer can, plus who is on the team.
 * - `reviewer` does the work: creates specs, runs agents, answers questions, approves.
 * - `viewer` can read every spec, trace and audit entry, and change nothing.
 *
 * Roles answer "is this account allowed to act at all". They do not replace the
 * transition table, which still decides which actor *type* may take which edge: an
 * agent can never approve, whatever role the person who started it holds.
 */

export const TEAM_ROLES = ['owner', 'reviewer', 'viewer'] as const;
export type TeamRole = (typeof TEAM_ROLES)[number];

export const TEAM_PERMISSIONS = ['read', 'write', 'approve', 'manage_team'] as const;
export type TeamPermission = (typeof TEAM_PERMISSIONS)[number];

const GRANTS: Record<TeamRole, readonly TeamPermission[]> = {
  owner: ['read', 'write', 'approve', 'manage_team'],
  reviewer: ['read', 'write', 'approve'],
  viewer: ['read'],
};

export function isTeamRole(value: unknown): value is TeamRole {
  return typeof value === 'string' && (TEAM_ROLES as readonly string[]).includes(value);
}

export function roleAllows(role: TeamRole, permission: TeamPermission): boolean {
  return GRANTS[role].includes(permission);
}

/** What a role may do, in the words the team page shows. */
export const ROLE_SUMMARY: Record<TeamRole, string> = {
  owner: 'Everything, plus who is on the team',
  reviewer: 'Create specs, run agents and approve',
  viewer: 'Read everything, change nothing',
};

/**
 * How many different people must approve each artifact before it moves on.
 *
 * Set per server with `SDD_REQUIRED_APPROVALS` and copied onto each spec when it is
 * created, so changing the setting never moves the goalposts for a spec already under
 * review. Capped at 5: past that a team wants a process, not a number.
 */
export const MIN_REQUIRED_APPROVALS = 1;
export const MAX_REQUIRED_APPROVALS = 5;

export function requiredApprovalsFromEnv(
  env: Readonly<Record<string, string | undefined>>,
): number {
  const raw = (env['SDD_REQUIRED_APPROVALS'] ?? '').trim();
  if (raw.length === 0) return MIN_REQUIRED_APPROVALS;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < MIN_REQUIRED_APPROVALS || n > MAX_REQUIRED_APPROVALS) {
    throw new Error(
      `SDD_REQUIRED_APPROVALS must be a whole number from ${String(MIN_REQUIRED_APPROVALS)} ` +
        `to ${String(MAX_REQUIRED_APPROVALS)}; it is "${raw}"`,
    );
  }
  return n;
}
