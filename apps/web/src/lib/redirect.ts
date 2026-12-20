/**
 * Returns true for same-origin paths, rejecting absolute URLs and protocol-relative URLs.
 *
 * @param path - The redirect target to validate.
 * @returns True when the path starts with `/` but not `//`.
 */
export function isInternalPath(path: string): boolean {
  return path.startsWith('/') && !path.startsWith('//');
}

/** The API path an agent authorization returns to after sign-in. */
const AGENT_AUTHORIZE_PATH = '/oauth/authorize';

/**
 * Whether a sign-in redirect leads back to the agent authorization endpoint. That endpoint lives on the
 * API, not in this app, so the browser must load it in full rather than through client-side routing.
 * Only that exact same-origin path qualifies, so no other API path or outside URL can ride on it.
 *
 * @param path - The redirect target, already known to be internal.
 * @returns True for `/oauth/authorize`, with or without a query.
 */
export function isAgentAuthorizationPath(path: string): boolean {
  if (!isInternalPath(path)) return false;
  const [pathname] = path.split(/[?#]/, 1);
  return pathname === AGENT_AUTHORIZE_PATH;
}
