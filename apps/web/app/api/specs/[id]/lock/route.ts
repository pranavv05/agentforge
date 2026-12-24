import { getDb } from '@agentforge/db';
import { buildSpecLock, loadOrCreateSigner } from '@agentforge/orchestrator';
import { handle } from '@/lib/handler';

/**
 * `GET /api/specs/:id/lock` — the approved spec as a signed lock, to commit at
 * `.agentforge/specs/<id>.lock.json` so CI can check pull requests against it.
 *
 * `?part=key` returns the server's public key instead, for `.agentforge/signing-key.pub`.
 * The private key never leaves the server. Refused (400) until requirements, design and
 * tasks are each approved at their current version.
 */
export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  const { id } = await params;
  const part = new URL(request.url).searchParams.get('part');
  const response = await handle(request, ({ actor }) => {
    const signer = loadOrCreateSigner();
    return part === 'key'
      ? { public_key: signer.publicKeyPem }
      : buildSpecLock(getDb(), id, { signer, actor: actor.id });
  });
  if (!response.ok) return response;

  if (part === 'key') {
    const { public_key: pem } = (await response.json()) as { public_key: string };
    return new Response(pem, {
      headers: {
        'Content-Type': 'application/x-pem-file',
        'Content-Disposition': 'attachment; filename="signing-key.pub"',
        'Cache-Control': 'no-store',
      },
    });
  }
  response.headers.set('Content-Disposition', `attachment; filename="${id}.lock.json"`);
  response.headers.set('Cache-Control', 'no-store');
  return response;
}
