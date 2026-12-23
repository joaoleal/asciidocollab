/**
 * Decides which web origins may open a collaboration socket.
 *
 * An instance normally has one address, so the site address is enough. A separate list is only for sites reached under
 * several. An unusable site address is refused, because an empty result turns the Origin check off.
 *
 * @param configured - Comma-separated origins; wins over the site address when it names any.
 * @param siteUrl - Address people open the app on, or an empty string.
 * @returns The accepted origins; empty when neither argument is set, which disables the check.
 * @throws {Error} When the site address is needed and is not an http(s) URL.
 */
export function resolveAllowedOrigins(configured: string, siteUrl: string): string[] {
  const listed = configured
    .split(',')
    .map((origin) => origin.trim())
    .filter((origin) => origin.length > 0);
  if (listed.length > 0 || siteUrl === '') return listed;

  const site = URL.canParse(siteUrl) ? new URL(siteUrl) : null;
  if (site === null || !['http:', 'https:'].includes(site.protocol)) {
    throw new Error(`ASCIIDOCOLLAB_API_FRONTEND_URL must be an http(s) URL such as https://docs.example.com, not "${siteUrl}"`);
  }
  return [site.origin];
}
