import { SetMemberRoleRequestSchema, SetMemberRoleResponseSchema } from '@agentforge/contract';
import { handle, parseBody } from '@/lib/handler';
import { setMemberRole } from '@/lib/team';

/** `POST /api/team/:userId/role` — owner only. Never leaves the server without an owner. */
export function POST(
  request: Request,
  { params }: { params: Promise<{ userId: string }> },
): Promise<Response> {
  return handle(
    request,
    async ({ log }) => {
      const { userId } = await params;
      const body = await parseBody(request, SetMemberRoleRequestSchema);
      const member = setMemberRole(userId, body.role);
      log.info({ user_id: userId, role: body.role }, 'team role changed');
      return SetMemberRoleResponseSchema.parse({ member });
    },
    { need: 'manage_team' },
  );
}
