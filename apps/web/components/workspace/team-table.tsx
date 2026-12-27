'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { TEAM_ROLES, createClient, type TeamMember, type TeamRole } from '@agentforge/contract';
import { ErrorNote } from '@/components/workspace/error-note';
import { explainError, type ErrorExplanation } from '@/components/workspace/explain-error';
import { announce } from '@/components/workspace/announcer';

const client = createClient();

/**
 * The member list, with an owner's controls.
 *
 * A role change applies on that person's next click: the server reads roles from the
 * user table on every request, not from their session. Removal asks once, in words,
 * because it signs the person out everywhere.
 */
export function TeamTable({
  members,
  you,
  canManage,
}: {
  members: readonly TeamMember[];
  you: string;
  canManage: boolean;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<ErrorExplanation | null>(null);

  async function run(id: string, act: () => Promise<unknown>, done: string): Promise<void> {
    setError(null);
    setBusy(id);
    try {
      await act();
      announce(done);
      router.refresh();
    } catch (caught) {
      setError(explainError(caught, 'Nothing was changed.'));
    } finally {
      setBusy(null);
    }
  }

  return (
    <section aria-label="Members">
      {error !== null && <ErrorNote className="team__error" error={error} />}
      <table className="team__table">
        <thead>
          <tr>
            <th scope="col">Name</th>
            <th scope="col">Email</th>
            <th scope="col">Role</th>
            {canManage && (
              <th scope="col">
                <span className="visually-hidden">Actions</span>
              </th>
            )}
          </tr>
        </thead>
        <tbody>
          {members.map((m) => (
            <tr key={m.id}>
              <td>
                {m.name}
                {m.id === you && <span className="team__you"> (you)</span>}
              </td>
              <td className="mono">{m.email}</td>
              <td>
                {canManage ? (
                  <select
                    aria-label={`Role for ${m.email}`}
                    value={m.role}
                    disabled={busy !== null}
                    onChange={(event) => {
                      const role = event.target.value as TeamRole;
                      void run(
                        m.id,
                        () => client.setMemberRole(m.id, role),
                        `${m.email} is now a ${role}.`,
                      );
                    }}
                  >
                    {TEAM_ROLES.map((r) => (
                      <option key={r} value={r}>
                        {r}
                      </option>
                    ))}
                  </select>
                ) : (
                  m.role
                )}
              </td>
              {canManage && (
                <td>
                  {m.id !== you && (
                    <button
                      type="button"
                      className="btn team__remove"
                      disabled={busy !== null}
                      onClick={() => {
                        if (
                          !window.confirm(
                            `Remove ${m.email}? They are signed out everywhere. Their past decisions stay in the audit log.`,
                          )
                        ) {
                          return;
                        }
                        void run(m.id, () => client.removeMember(m.id), `${m.email} was removed.`);
                      }}
                    >
                      Remove
                    </button>
                  )}
                </td>
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}
