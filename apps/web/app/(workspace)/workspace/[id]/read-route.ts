import { headers } from 'next/headers';
import { ApiErrorSchema } from '@agentforge/contract';
import type { z } from 'zod';

/**
 * Reads one of the app's own API routes in-process, as the signed-in reader.
 *
 * For views whose read model lives in the route itself rather than in an orchestrator
 * function (the compliance trace is computed in its route), so the page shows exactly what
 * the API serves and the two cannot drift. The request carries the reader's own cookies,
 * so the route's authentication runs as it would for a fetch, and the answer is parsed
 * with the contract schema like any other boundary.
 */
export type RouteHandler<P> = (
  request: Request,
  context: { params: Promise<P> },
) => Promise<Response>;

export type RouteRead<T> =
  | { readonly ok: true; readonly data: T }
  | { readonly ok: false; readonly code: string; readonly message: string };

export async function readRoute<T, P>(
  handler: RouteHandler<P>,
  path: string,
  params: P,
  schema: z.ZodType<T>,
): Promise<RouteRead<T>> {
  const request = new Request(new URL(path, 'http://workspace.internal'), {
    headers: new Headers(await headers()),
  });
  const response = await handler(request, { params: Promise.resolve(params) });
  const body: unknown = await response.json();

  if (response.ok) return { ok: true, data: schema.parse(body) };

  const error = ApiErrorSchema.parse(body).error;
  return { ok: false, code: error.code, message: error.message };
}
