import { GetTeamResponseSchema, requiredApprovalsFromEnv } from '@agentforge/contract';
import { handle } from '@/lib/handler';
import { listMembers } from '@/lib/team';

/** `GET /api/team` — everyone on this server, their roles, and the approval rule. */
export function GET(request: Request): Promise<Response> {
  return handle(request, ({ userId }) =>
    GetTeamResponseSchema.parse({
      members: listMembers(),
      you: userId,
      required_approvals: requiredApprovalsFromEnv(process.env),
      sign_up:
        (process.env['SDD_SIGNUP'] ?? '').trim().toLowerCase() === 'open' ? 'open' : 'invite',
    }),
  );
}
