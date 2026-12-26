import {
  ForbiddenError,
  NotFoundError,
  type TeamMember,
  type TeamRole,
  ValidationError,
  isTeamRole,
} from '@agentforge/contract';
import { getDb } from '@agentforge/db';

/**
 * Who is on the team, and the two changes an owner can make to it.
 *
 * Better Auth owns the user table's writes in general: passwords, sessions, emails. The
 * role column is ours, so changing it here does not go around anything Better Auth
 * checks. Removing a person deletes their account row, which cascades to their sessions
 * and sign-in methods, so they are signed out everywhere at once. Their past approvals
 * and audit entries stay, because those record an email as text, not a foreign key: the
 * log says who decided at the time, and removing someone later must not rewrite that.
 */

interface UserRow {
  id: string;
  name: string;
  email: string;
  role: unknown;
  createdAt: number;
}

function present(row: UserRow): TeamMember {
  return {
    id: row.id,
    name: row.name,
    email: row.email,
    role: isTeamRole(row.role) ? row.role : 'viewer',
    joined_at: new Date(row.createdAt).toISOString(),
  };
}

export function listMembers(): TeamMember[] {
  const rows = getDb()
    .$client.prepare('SELECT id, name, email, role, createdAt FROM user ORDER BY createdAt, id')
    .all() as UserRow[];
  return rows.map(present);
}

function requireMember(userId: string): TeamMember {
  const row = getDb()
    .$client.prepare('SELECT id, name, email, role, createdAt FROM user WHERE id = ?')
    .get(userId) as UserRow | undefined;
  if (row === undefined) {
    throw new NotFoundError('no one on the team has that id', { user_id: userId });
  }
  return present(row);
}

function owners(): number {
  const row = getDb()
    .$client.prepare("SELECT count(*) AS n FROM user WHERE role = 'owner'")
    .get() as { n: number } | undefined;
  return row?.n ?? 0;
}

/**
 * Changes a member's role. Refused if it would leave the server with no owner, because
 * then no one could ever change a role again short of editing the database.
 */
export function setMemberRole(userId: string, role: unknown): TeamMember {
  if (!isTeamRole(role)) {
    throw new ValidationError('role must be owner, reviewer or viewer', { role });
  }
  const db = getDb().$client;
  return db
    .transaction((): TeamMember => {
      const member = requireMember(userId);
      if (member.role === 'owner' && role !== 'owner' && owners() <= 1) {
        throw new ForbiddenError(
          `${member.email} is the only owner. Make someone else an owner first.`,
          { user_id: userId },
        );
      }
      db.prepare('UPDATE user SET role = ?, updatedAt = ? WHERE id = ?').run(
        role,
        Date.now(),
        userId,
      );
      return { ...member, role: role satisfies TeamRole };
    })
    .immediate();
}

/** Removes a member. An owner cannot remove themselves, so the last owner never can. */
export function removeMember(userId: string, by: string): string {
  if (userId === by) {
    throw new ForbiddenError('you cannot remove yourself; ask another owner', { user_id: userId });
  }
  const db = getDb().$client;
  return db
    .transaction((): string => {
      const member = requireMember(userId);
      if (member.role === 'owner' && owners() <= 1) {
        throw new ForbiddenError(`${member.email} is the only owner.`, { user_id: userId });
      }
      db.prepare('DELETE FROM user WHERE id = ?').run(userId);
      return member.email;
    })
    .immediate();
}
