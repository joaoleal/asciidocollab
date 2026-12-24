/** Resolves a path the way a browser does; the host is never contacted. */
const PLACEHOLDER_ORIGIN = 'http://internal.invalid';

/** A backslash, which browsers read as a slash, or a control character, which they drop from an address. */
const MISREAD_CHARACTERS = /[\\\p{Cc}]/u;

/**
 * Tells whether a redirect target stays in this app: it resolves, as a browser resolves it, to a path of
 * the same origin. A path a browser could read as another host is refused.
 *
 * @param path - The redirect target to validate.
 * @returns True only for a path starting with a single `/` that keeps the origin.
 */
export function isInternalPath(path: string): boolean {
  if (!path.startsWith('/') || path.startsWith('//') || MISREAD_CHARACTERS.test(path)) return false;
  if (!URL.canParse(path, PLACEHOLDER_ORIGIN)) return false;
  const resolved = new URL(path, PLACEHOLDER_ORIGIN);
  return resolved.origin === PLACEHOLDER_ORIGIN && !resolved.pathname.startsWith('//');
}

/** The pages of this app where a person decides about an agent, or asks an administrator for one. */
const AGENT_PAGES: ReadonlySet<string> = new Set(['/agent-consent', '/agent-request']);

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

/**
 * Whether a path leads back to an agent's request: its authorization endpoint, or a page of this app where
 * the request is decided or an administrator is asked for the program. Only these are kept while a person confirms their email address first.
 *
 * @param path - The address to go back to.
 * @returns True for exactly those paths, with or without a query.
 */
export function isAgentRequestPath(path: string): boolean {
  if (isAgentAuthorizationPath(path)) return true;
  if (!isInternalPath(path)) return false;
  const [pathname] = path.split(/[?#]/, 1);
  return AGENT_PAGES.has(pathname);
}
