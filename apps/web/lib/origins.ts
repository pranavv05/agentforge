const LOOPBACK_HOSTS = ['localhost', '127.0.0.1', '[::1]'];

/**
 * The other spellings of a loopback base URL.
 *
 * Better Auth refuses a sign-in whose Origin is not the base URL. Opening the app at
 * http://127.0.0.1:3000 when BETTER_AUTH_URL says localhost is the same machine, but
 * every sign-in answered "Invalid origin". A non-loopback base URL gets nothing extra.
 */
export function loopbackOrigins(baseURL: string): string[] {
  const url = new URL(baseURL);
  if (!LOOPBACK_HOSTS.includes(url.hostname)) return [];
  const port = url.port === '' ? '' : `:${url.port}`;
  return LOOPBACK_HOSTS.map((host) => `${url.protocol}//${host}${port}`);
}
