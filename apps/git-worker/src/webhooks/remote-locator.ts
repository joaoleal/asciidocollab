/** A repository remote's location, split into what a provider API URL is built from. */
export interface RemoteLocation {
  /** `scheme://host[:port]` — `https` for an scp-style remote. */
  readonly origin: string;
  /** The lower-cased hostname. */
  readonly host: string;
  /** The path segments, URL-decoded, with a trailing `.git` removed from the last one. */
  readonly segments: readonly string[];
}

const SCP_REMOTE = /^[\w.-]+@([\w.-]+):([^\s\\]+)$/;

function decodeSegments(path: string): string[] | null {
  const segments = path.split('/').filter((segment) => segment.length > 0);
  if (segments.length === 0) return null;
  try {
    const decoded = segments.map((segment) => decodeURIComponent(segment));
    const last = decoded.at(-1) ?? '';
    decoded[decoded.length - 1] = last.toLowerCase().endsWith('.git') ? last.slice(0, -'.git'.length) : last;
    return decoded.some((segment) => segment.length === 0 || segment === '.' || segment === '..') ? null : decoded;
  } catch {
    return null;
  }
}

/**
 * Splits a remote URL (`https://[user@]host[:port]/path.git` or scp-style `git@host:path.git`) into
 * origin, host and path segments.
 *
 * @param remoteUrl - The repository's remote URL.
 * @returns The location, or null when it is neither form or names no path.
 */
export function locateRemote(remoteUrl: string): RemoteLocation | null {
  if (remoteUrl.includes('\\')) return null;
  const scp = SCP_REMOTE.exec(remoteUrl);
  if (scp !== null) {
    const segments = decodeSegments(scp[2]);
    const host = scp[1].toLowerCase();
    return segments === null ? null : { origin: `https://${host}`, host, segments };
  }
  let parsed: URL;
  try {
    parsed = new URL(remoteUrl);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
  const segments = decodeSegments(parsed.pathname);
  return segments === null ? null : { origin: `${parsed.protocol}//${parsed.host}`, host: parsed.hostname.toLowerCase(), segments };
}

/**
 * @param segment - One path segment.
 * @returns It, percent-encoded for use as one URL path segment.
 */
export function pathSegment(segment: string): string {
  return encodeURIComponent(segment);
}

/**
 * Strips trailing slashes without a backtracking regular expression.
 *
 * @param url - A configured base URL.
 * @returns The URL with no trailing `/`.
 */
export function withoutTrailingSlashes(url: string): string {
  let end = url.length;
  while (end > 0 && url[end - 1] === '/') end -= 1;
  return url.slice(0, end);
}
