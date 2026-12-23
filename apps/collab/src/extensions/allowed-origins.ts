/**
 * Decides which web origins may join a document.
 *
 * An instance has one address, because the API accepts changes from the site address alone, so that address is enough.
 * An unusable one is refused, because an empty result turns the Origin check off.
 *
 * @param configured - Comma-separated origins; replaces the site address when it names any.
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
