/**
 * The workspace home.
 *
 * Until the overview's read model (`GET /api/overview`, `getOverview`) is merged from the
 * backend branch, the home is the new-spec screen it always was, so `/workspace` never
 * 404s for someone who lands on it after signing in.
 */
export { default, metadata } from './new/page';
