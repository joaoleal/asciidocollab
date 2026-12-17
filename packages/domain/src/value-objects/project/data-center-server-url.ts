import { ValidationError } from '../../errors/common/validation-error';

/** Longest server base URL accepted — far beyond any real host plus context path. */
export const DATA_CENTER_SERVER_URL_MAX_LENGTH = 2048;

/** One context-path segment: unreserved URL characters only, so no encoding or dot tricks survive. */
const CONTEXT_SEGMENT_PATTERN = /^[A-Za-z0-9_~-][A-Za-z0-9._~-]*$/;

/** A Data Center project key, or `~user` for a personal repository. */
const PROJECT_KEY_PATTERN = /^~?[A-Za-z0-9_-]+$/;

/** A Data Center repository slug (the `.git` suffix is optional on a clone URL). */
const REPOSITORY_SLUG_PATTERN = /^[A-Za-z0-9_-][A-Za-z0-9._-]*$/;

/**
 * Parses an absolute HTTPS URL that carries no credentials, query, fragment, backslash or
 * percent-encoding — the forms that let two URL parsers disagree on where a request goes.
 */
function parseStrictHttpsUrl(raw: string): URL {
  if (raw.length > DATA_CENTER_SERVER_URL_MAX_LENGTH || /[\\%\s]/.test(raw)) {
    throw new ValidationError('Invalid Bitbucket Data Center server URL');
  }
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new ValidationError('Invalid Bitbucket Data Center server URL');
  }
  const hasExtras = url.username !== '' || url.password !== '' || url.search !== '' || url.hash !== '';
  if (url.protocol !== 'https:' || url.hostname === '' || hasExtras || raw.includes('?') || raw.includes('#')) {
    throw new ValidationError('Invalid Bitbucket Data Center server URL');
  }
  return url;
}

/** Splits a URL path into its non-empty segments, refusing any dot segment the raw text held. */
function pathSegments(rawUrl: string, url: URL): string[] {
  const rawPath = rawUrl.slice(rawUrl.indexOf('//') + 2).replace(/^[^/]*/, '');
  if (rawPath.split('/').some((segment) => segment === '.' || segment === '..')) {
    throw new ValidationError('Invalid Bitbucket Data Center server URL');
  }
  return url.pathname.split('/').filter((segment) => segment.length > 0);
}

/**
 * Validates a Bitbucket Data Center server base URL against the repository URL it must contain,
 * and normalizes it. This is the boundary of the per-connection egress exemption the git-worker
 * grants a user-chosen Data Center server, so it is deliberately strict: HTTPS only, no
 * credentials/query/fragment/encoding, and the remote must be exactly
 * `<base>/scm/<PROJECT>/<repo>[.git]` on the same host and port.
 *
 * @param rawServerUrl - The server base URL the user entered, e.g. `https://bb.corp:7990/context`.
 * @param remoteUrl - The repository clone URL the connection uses.
 * @returns The normalized base URL: lowercased host, default port dropped, no trailing slash.
 * @throws {ValidationError} When the server URL is missing or malformed, or the remote is not an
 *   `/scm/` clone URL under it.
 */
export function normalizeDataCenterServerUrl(rawServerUrl: string | null | undefined, remoteUrl: string): string {
  const trimmed = rawServerUrl?.trim() ?? '';
  if (trimmed.length === 0) {
    throw new ValidationError('A Bitbucket Data Center server URL is required');
  }
  const server = parseStrictHttpsUrl(trimmed);
  const context = pathSegments(trimmed, server);
  if (!context.every((segment) => CONTEXT_SEGMENT_PATTERN.test(segment))) {
    throw new ValidationError('Invalid Bitbucket Data Center server URL');
  }

  const remote = parseStrictHttpsUrl(remoteUrl);
  if (remote.host !== server.host) {
    throw new ValidationError('The repository URL must be on the Bitbucket Data Center server');
  }
  const remotePath = pathSegments(remoteUrl, remote);
  const contextMatches = context.every((segment, index) => remotePath[index] === segment);
  const rest = remotePath.slice(context.length);
  const isScmCloneUrl =
    contextMatches &&
    rest.length === 3 &&
    rest[0] === 'scm' &&
    PROJECT_KEY_PATTERN.test(rest[1]) &&
    REPOSITORY_SLUG_PATTERN.test(rest[2]);
  if (!isScmCloneUrl) {
    throw new ValidationError('The repository URL must be <server>/scm/<PROJECT>/<repository>.git');
  }

  const contextPath = context.length === 0 ? '' : `/${context.join('/')}`;
  return `https://${server.host}${contextPath}`;
}

/** The refusal for a Data Center repository URL whose server cannot be read off it. */
const CLONE_URL_SHAPE_MESSAGE =
  'A Bitbucket Data Center repository URL must look like https://<server>/scm/<PROJECT>/<repository>.git';

/**
 * Derives a Bitbucket Data Center server base URL from the repository's clone URL. A Data Center
 * HTTPS clone URL is always `https://host[:port][/context]/scm/<PROJECT>/<repo>[.git]`, so the
 * server is everything before the `/scm/` segment that is followed by exactly a project and a
 * repository. The derived base is then put through {@link normalizeDataCenterServerUrl}, the same
 * strict check (HTTPS only, no credentials/query/fragment/encoding) that bounds the egress
 * exemption the git-worker grants the server.
 *
 * @param remoteUrl - The repository clone URL as entered.
 * @returns The normalized server base URL: lowercased host, default port dropped, no trailing slash.
 * @throws {ValidationError} When the URL is not an HTTPS `/scm/` clone URL of that shape.
 */
export function dataCenterServerUrlFromRemoteUrl(remoteUrl: string): string {
  const trimmed = remoteUrl.trim();
  try {
    const remote = parseStrictHttpsUrl(trimmed);
    const segments = pathSegments(trimmed, remote);
    const scmIndex = segments.length - 3;
    if (scmIndex < 0 || segments[scmIndex] !== 'scm') {
      throw new ValidationError(CLONE_URL_SHAPE_MESSAGE);
    }
    const contextPath = segments.slice(0, scmIndex).map((segment) => `/${segment}`).join('');
    return normalizeDataCenterServerUrl(`https://${remote.host}${contextPath}`, trimmed);
  } catch (error) {
    // Every refusal names the one shape that works, never the server URL the user did not type.
    if (error instanceof ValidationError) throw new ValidationError(CLONE_URL_SHAPE_MESSAGE);
    throw error;
  }
}
