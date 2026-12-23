/**
 * Value of `NEXT_PUBLIC_API_URL` and `NEXT_PUBLIC_COLLAB_URL` for a deployment that serves the app, the
 * API and the collaboration socket from one origin.
 *
 * `NEXT_PUBLIC_*` values are inlined at build time, so an image built with real addresses works for one
 * domain only. With this value the browser takes the address from the page it has open, so one image
 * works for any domain. The API and the collaboration server decide which domain they accept.
 */
export const SAME_ORIGIN = 'same-origin';

const DEVELOPMENT_API_URL = 'http://localhost:4000';
const DEVELOPMENT_COLLAB_URL = 'ws://localhost:4002';

/** Path the edge proxy routes to the collaboration server. */
const COLLAB_PATH = '/collab';

/** The parts of the open page's address that public URLs are derived from. */
export type PageAddress = Pick<Location, 'origin' | 'protocol' | 'host'>;

/**
 * Resolves the public API base URL from its build-time setting.
 *
 * The result is absolute even for the same origin, because callers also pass it to workers and to `new URL()`.
 *
 * @param configured - Build-time setting: a URL, `SAME_ORIGIN`, or nothing.
 * @param page - Address of the open page; `undefined` on the server, which has none.
 * @returns The configured URL unchanged, or the origin of the open page.
 */
export function resolveApiOrigin(configured: string | undefined, page: PageAddress | undefined): string {
  if (configured === SAME_ORIGIN) return page?.origin ?? DEVELOPMENT_API_URL;
  return configured ?? DEVELOPMENT_API_URL;
}

/**
 * Resolves the WebSocket URL of the collaboration server from its build-time setting.
 *
 * @param configured - Build-time setting: a URL, `SAME_ORIGIN`, or nothing.
 * @param page - Address of the open page; `undefined` on the server, which has none.
 * @returns A `wss:` URL for an https page and a `ws:` URL for an http one, unless a URL is configured.
 */
export function resolveCollabUrl(configured: string | undefined, page: PageAddress | undefined): string {
  if (configured !== SAME_ORIGIN) return configured ?? DEVELOPMENT_COLLAB_URL;
  if (!page) return DEVELOPMENT_COLLAB_URL;
  return `${page.protocol === 'https:' ? 'wss:' : 'ws:'}//${page.host}${COLLAB_PATH}`;
}
