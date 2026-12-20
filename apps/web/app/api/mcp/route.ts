import { requireSpecById } from '@agentforge/orchestrator';
import { getDb } from '@agentforge/db';
import { isAgentForgeError } from '@agentforge/contract';
import { createSddServer } from '@agentforge/mcp-server';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import { checkRemoteAccess } from '@/lib/remote-mcp';

/**
 * `/api/mcp` — the implementation tools over MCP's Streamable HTTP transport.
 *
 * The same six tools as the stdio server (`get_approved_spec`, `next_task`, `start_task`,
 * `complete_task`, `release_task`, `get_acceptance_criteria`), for an agent that connects
 * by URL rather than starting a local process:
 *
 * ```
 * claude mcp add --transport http agentforge http://localhost:3000/api/mcp \
 *   --header "Authorization: Bearer $SDD_MCP_TOKEN" --header "X-SDD-Spec: spec_..."
 * ```
 *
 * Stateless: every request gets a fresh server and transport, so nothing is held in
 * memory between calls and the endpoint survives restarts and multiple instances. Access
 * is checked before any of it is built; see `lib/remote-mcp.ts` for the rules.
 *
 * Outside the frozen HTTP contract on purpose (see `test/routes.test.ts`): the request and
 * response shapes are MCP's, not this project's.
 */

export const dynamic = 'force-dynamic';

function refuse(status: number, message: string): Response {
  return Response.json(
    { jsonrpc: '2.0', error: { code: -32001, message }, id: null },
    { status, headers: status === 401 ? { 'WWW-Authenticate': 'Bearer' } : {} },
  );
}

async function serve(request: Request): Promise<Response> {
  const access = checkRemoteAccess(request.headers);
  if (!access.ok) return refuse(access.status, access.message);

  try {
    requireSpecById(getDb(), access.specId);
  } catch (error) {
    if (isAgentForgeError(error)) return refuse(404, `no spec ${access.specId}`);
    throw error;
  }

  const server = createSddServer({ specId: access.specId, cwd: access.repo });
  // No session id generator: stateless mode, one request per transport.
  const transport = new WebStandardStreamableHTTPServerTransport({ enableJsonResponse: true });
  await server.connect(transport);
  try {
    return await transport.handleRequest(request);
  } finally {
    await server.close();
  }
}

export function POST(request: Request): Promise<Response> {
  return serve(request);
}

export function GET(request: Request): Promise<Response> {
  return serve(request);
}

export function DELETE(request: Request): Promise<Response> {
  return serve(request);
}
