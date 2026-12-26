import type { Metadata } from 'next';
import { headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { ROLE_SUMMARY, TEAM_ROLES, requiredApprovalsFromEnv } from '@agentforge/contract';
import { getAuth } from '@/lib/auth';
import { roleOf } from '@/lib/actor';
import { listMembers } from '@/lib/team';
import { TeamTable } from '@/components/workspace/team-table';

export const metadata: Metadata = { title: 'Team' };
export const dynamic = 'force-dynamic';

/**
 * Who is on this server and what each person may do.
 *
 * Everyone can see the list, because "who approved this, and were they allowed to?" is a
 * question any reviewer may need answered. Only an owner gets the controls to change it.
 */
export default async function TeamPage() {
  const session = await getAuth().api.getSession({ headers: await headers() });
  if (session === null) redirect('/sign-in');

  const role = roleOf(session.user.id);
  const members = listMembers();
  const required = requiredApprovalsFromEnv(process.env);
  const open = (process.env['SDD_SIGNUP'] ?? '').trim().toLowerCase() === 'open';

  return (
    <main id="main" tabIndex={-1} className="stage ovStage">
      <div className="team">
        <header className="ov__head">
          <p className="ov__eyebrow">Team</p>
          <h1 className="ov__title">
            {members.length} {members.length === 1 ? 'person' : 'people'} on this server.
          </h1>
          <p className="ov__lede">
            {required === 1
              ? 'One approval moves each document on.'
              : `Each document needs ${String(required)} different people to approve it.`}{' '}
            {open
              ? 'Anyone can sign up, and starts as a viewer.'
              : 'Sign-up is invite-only: addresses in SDD_ALLOWED_EMAILS join as reviewers.'}
          </p>
        </header>

        <TeamTable members={members} you={session.user.id} canManage={role === 'owner'} />

        <dl className="team__roles">
          {TEAM_ROLES.map((r) => (
            <div key={r}>
              <dt>{r}</dt>
              <dd>{ROLE_SUMMARY[r]}</dd>
            </div>
          ))}
        </dl>
      </div>
    </main>
  );
}
