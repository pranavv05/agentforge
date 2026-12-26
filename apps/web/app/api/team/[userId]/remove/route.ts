import { RemoveMemberResponseSchema } from '@agentforge/contract';
import { handle } from '@/lib/handler';
import { removeMember } from '@/lib/team';

/**
 * `POST /api/team/:userId/remove` — owner only.
 *
 * Signs the person out everywhere. Their past decisions stay in the audit log under the
 * email they used, because the log records who decided at the time.
 */
export function POST(
  request: Request,
  { params }: { params: Promise<{ userId: string }> },
): Promise<Response> {
  return handle(
    request,
    async ({ log, userId: by }) => {
      const { userId } = await params;
      const removed = removeMember(userId, by);
      log.info({ user_id: userId }, 'team member removed');
      return RemoveMemberResponseSchema.parse({ removed });
    },
    { need: 'manage_team' },
  );
}
