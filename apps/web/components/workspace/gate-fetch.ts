import { z } from 'zod';
import {
  AgentForgeError,
  ApiErrorSchema,
  ContractViolationError,
  GetSpecGateResponseSchema,
  ROUTES,
  type GetSpecGateResponse,
} from '@agentforge/contract';

/**
 * `GET /api/specs/:id/gate`, validated.
 *
 * The typed client in `@agentforge/contract` does not carry this route yet, and the
 * contract package is not this track's to change, so this is the same three steps the
 * client performs, written once for one route: a non-2xx answer becomes an
 * `AgentForgeError` with the server's own code (so `explainError` can branch on it), and a
 * 2xx answer that does not match the contract schema is a loud `ContractViolationError`
 * rather than an `undefined` rendered into a verdict.
 *
 * A verdict screen is the last place a silently missing field is acceptable: a `proof`
 * that went missing would render as "not checked" and look like the truth.
 */
export async function fetchGate(
  specId: string,
  doFetch: typeof globalThis.fetch = globalThis.fetch.bind(globalThis),
): Promise<GetSpecGateResponse> {
  const path = ROUTES.getGate.path.replace(':id', encodeURIComponent(specId));

  const response = await doFetch(path, {
    method: 'GET',
    headers: { accept: 'application/json' },
    credentials: 'same-origin',
    cache: 'no-store',
  });

  const payload: unknown = await response.json().catch((cause: unknown) => {
    // An unreadable body is reported as what it is, not as an empty gate.
    throw new AgentForgeError(
      'INTERNAL',
      `getGate returned an unreadable body (status ${String(response.status)})`,
      { details: cause instanceof Error ? cause.message : String(cause) },
    );
  });

  if (!response.ok) {
    const asError = ApiErrorSchema.safeParse(payload);
    if (asError.success) {
      throw new AgentForgeError(asError.data.error.code, asError.data.error.message, {
        details: asError.data.error.details,
        correlationId: asError.data.error.correlation_id,
      });
    }
    throw new AgentForgeError('INTERNAL', `getGate failed with status ${String(response.status)}`, {
      details: payload,
    });
  }

  const parsed = GetSpecGateResponseSchema.safeParse(payload);
  if (!parsed.success) throw new ContractViolationError('getGate', z.flattenError(parsed.error));
  return parsed.data;
}
