import { betterAuth } from 'better-auth';
import { nextCookies } from 'better-auth/next-js';
import { getDb } from '@agentforge/db';
import { MIN_PASSWORD_LENGTH } from './password';
import { loopbackOrigins } from './origins';
import { APIError } from 'better-auth/api';
import { signUpDecision } from './signup-policy';

/**
 * Authentication.
 *
 * This is not decoration on top of the governance model — it is what makes the central
 * claim true. The audit log is meant to prove that *a named human* approved a specific
 * content hash. With a stubbed identity it could only prove that something claiming to
 * be human did, which is a much weaker statement for a system whose whole argument is
 * that gates are enforced rather than trusted.
 *
 * Email and password only. No OAuth provider: a third-party identity provider would add
 * client secrets to manage and an external dependency to a demo, and buys nothing here —
 * the question is *which human*, not *how they prefer to sign in*.
 *
 * It shares the application's SQLite connection rather than opening its own. One file,
 * one connection, so a user row and the audit row naming it commit to the same database
 * and a backup can never capture one without the other.
 *
 * **Why this is built lazily.** `next build` evaluates every route module to collect
 * its configuration, with `NODE_ENV=production` and none of the runtime environment
 * present. Constructing the instance at module scope therefore ran the secret check
 * during the build — which failed the build — and opened a SQLite connection while
 * compiling, which it has no business doing. Both are side effects that belong to
 * serving a request, so they happen on the first request instead.
 */

/**
 * The session secret.
 *
 * Deliberately fails loudly rather than defaulting. A signing key with a fallback value
 * is the kind of thing that ships to production unnoticed, and here it would mean
 * forgeable sessions — which in this system means forgeable approvals.
 */
function authSecret(): string {
  const secret = process.env['BETTER_AUTH_SECRET']?.trim();

  if (secret === undefined || secret.length === 0) {
    // Tests and local development get a fixed, obviously-not-secret value, and only
    // outside production. `next build` sets NODE_ENV=production, so a deployed server
    // cannot reach this branch.
    if (process.env.NODE_ENV !== 'production') {
      return 'dev-only-insecure-secret-for-local-agentforge';
    }

    throw new Error(
      'BETTER_AUTH_SECRET is not set. Sessions are signed with it, so without it ' +
        'approvals would be forgeable. Generate one with `openssl rand -base64 32`.',
    );
  }

  if (secret.length < 32) {
    throw new Error(
      `BETTER_AUTH_SECRET is ${String(secret.length)} characters; use at least 32. ` +
        'Generate one with `openssl rand -base64 32`.',
    );
  }

  return secret;
}

function createAuth() {
  const baseURL = process.env['BETTER_AUTH_URL'] ?? 'http://localhost:3000';
  return betterAuth({
    // The raw better-sqlite3 handle from the shared connection.
    database: getDb().$client,
    secret: authSecret(),
    baseURL,
    trustedOrigins: loopbackOrigins(baseURL),

    emailAndPassword: {
      enabled: true,
      // 12 is a floor, not a recommendation; the UI asks for more.
      minPasswordLength: MIN_PASSWORD_LENGTH,
      maxPasswordLength: 200,
      // No email transport is configured, so a reset link would go nowhere. Saying so is
      // better than offering a flow that silently fails.
      requireEmailVerification: false,
    },

    user: {
      additionalFields: {
        /**
         * Team role: owner, reviewer or viewer (see @agentforge/contract roles.ts).
         *
         * Set by the server when the account is created, from the sign-up policy, and
         * changed only by an owner on the team page. `input: false` is the point: a
         * client that sends `role: 'owner'` with its sign-up gets the policy's answer,
         * not its own.
         */
        role: {
          type: 'string',
          required: false,
          defaultValue: 'viewer',
          input: false,
        },
      },
    },

    databaseHooks: {
      user: {
        create: {
          // Who may sign up, and with which role, is a governance rule, not a
          // convenience: see lib/signup-policy.ts.
          before: (user) => {
            const row = getDb().$client.prepare('SELECT count(*) AS n FROM user').get() as
              { n: number } | undefined;
            const decision = signUpDecision({
              email: user.email,
              existingUsers: row?.n ?? 0,
              env: process.env,
            });
            if (!decision.allowed) {
              return Promise.reject(new APIError('FORBIDDEN', { message: decision.message }));
            }
            return Promise.resolve({ data: { ...user, role: decision.role } });
          },
        },
      },
    },

    session: {
      expiresIn: 60 * 60 * 24 * 7,
      updateAge: 60 * 60 * 24,
    },

    advanced: {
      // Approvals are state-changing POSTs, so same-site cookies are the first line of
      // CSRF defence and Better Auth's origin check is the second.
      defaultCookieAttributes: {
        sameSite: 'lax',
        httpOnly: true,
        // Secure whenever the server is reached over HTTPS. Keyed on the URL, not on
        // NODE_ENV: a production build opened at http://192.168.x.x would otherwise set
        // cookies the browser drops, and sign-in would fail with no visible reason.
        secure: baseURL.startsWith('https://'),
      },
    },

    // Must be last: it lets server actions and route handlers set cookies.
    plugins: [nextCookies()],
  });
}

export type Auth = ReturnType<typeof createAuth>;

let instance: Auth | null = null;

/**
 * The auth instance, built once on first use.
 *
 * Memoised rather than re-created per call: Better Auth holds the database handle and
 * the session machinery, and building it per request would mean a new Kysely wrapper
 * around the same SQLite connection on every single authenticated read.
 */
export function getAuth(): Auth {
  instance ??= createAuth();
  return instance;
}

export type Session = Auth['$Infer']['Session'];
