import type { PinnedHttpsTransport } from './pinned-https.js';

/** The unauthenticated endpoint every Bitbucket Server / Data Center answers with its version. */
export const APPLICATION_PROPERTIES_PATH = '/rest/api/1.0/application-properties';

/** How long a server that proved to be Bitbucket stays proven, per server and pinned address. */
const DEFAULT_CONFIRMATION_TTL_MS = 10 * 60 * 1000;

/** Abandons a probe that has not answered after this long. */
const DEFAULT_PROBE_TIMEOUT_MS = 10_000;

/** A server base URL together with the vetted address a probe must connect to. */
export interface ProbeTarget {
  /** The normalized server base URL, e.g. `https://bitbucket.corp.example:7990/context`. */
  readonly serverUrl: string;
  /** The address the server's host resolved to and was vetted at. */
  readonly address: string;
}

/** Confirms that a user-named server is a Bitbucket Data Center (or Server) instance. */
export interface BitbucketServerProbe {
  /**
   * Never throws: a transport failure, a non-200 answer or a body that does not identify Bitbucket
   * all resolve to false.
   *
   * @param target - The server and the pinned address to ask.
   * @returns True only when the server identified itself as Bitbucket.
   */
  confirm(target: ProbeTarget): Promise<boolean>;
}

/** Everything {@link createBitbucketServerProbe} needs. */
export interface BitbucketServerProbeOptions {
  /** Sends the pinned, verified HTTPS request. */
  readonly transport: PinnedHttpsTransport;
  /** Per-probe timeout; 10 s by default. */
  readonly timeoutMs?: number;
  /** How long a confirmation is reused; 10 minutes by default. */
  readonly confirmationTtlMs?: number;
  /** The clock, for tests. */
  readonly now?: () => number;
}

/**
 * Whether an `application-properties` answer identifies Bitbucket. Atlassian documents the endpoint
 * as needing no authentication and answering
 * `{"version":"…","buildNumber":"…","buildDate":"…","displayName":"…Bitbucket"}` (the documented
 * example `displayName` is `"Example.com Bitbucket"`), so all three of version, build number and
 * a display name naming Bitbucket are required.
 *
 * @param body - The parsed JSON answer.
 * @returns True when the answer has the Bitbucket shape.
 */
export function isBitbucketApplicationProperties(body: unknown): boolean {
  if (typeof body !== 'object' || body === null) return false;
  const version: unknown = Reflect.get(body, 'version');
  const buildNumber: unknown = Reflect.get(body, 'buildNumber');
  const displayName: unknown = Reflect.get(body, 'displayName');
  return (
    typeof version === 'string' &&
    /^\d+\.\d+/.test(version) &&
    typeof buildNumber === 'string' &&
    buildNumber.length > 0 &&
    typeof displayName === 'string' &&
    /bitbucket/i.test(displayName)
  );
}

/** Parses JSON, or yields undefined for anything that is not. */
function parseJson(text: string): unknown {
  try {
    const parsed: unknown = JSON.parse(text);
    return parsed;
  } catch {
    return undefined;
  }
}

/**
 * Builds the probe that stands between a user-chosen server and every git or API call to it: before
 * anything authenticated is sent, the server must answer its unauthenticated application-properties
 * endpoint as Bitbucket. That keeps the per-connection exemption from becoming a way to send requests
 * to arbitrary internal HTTP services. The answer is only ever classified — never returned, logged or
 * echoed — and a positive answer is reused for a short while, per server and pinned address, so a
 * repository's routine fetches do not each pay for a second request.
 *
 * @param options - The transport, and for tests the timeout, reuse window and clock.
 * @returns A probe that confirms a server at most once per reuse window, and never throws.
 */
export function createBitbucketServerProbe(options: BitbucketServerProbeOptions): BitbucketServerProbe {
  const ttlMs = options.confirmationTtlMs ?? DEFAULT_CONFIRMATION_TTL_MS;
  const now = options.now ?? Date.now;
  const confirmedUntil = new Map<string, number>();

  return {
    async confirm(target) {
      const key = `${target.serverUrl}|${target.address}`;
      const until = confirmedUntil.get(key);
      if (until !== undefined && until > now()) return true;
      confirmedUntil.delete(key);

      try {
        const response = await options.transport({
          url: `${target.serverUrl}${APPLICATION_PROPERTIES_PATH}`,
          address: target.address,
          method: 'GET',
          headers: { Accept: 'application/json', 'User-Agent': 'asciidocollab-git-worker' },
          timeoutMs: options.timeoutMs ?? DEFAULT_PROBE_TIMEOUT_MS,
        });
        const confirmed = response.status === 200 && isBitbucketApplicationProperties(parseJson(response.bodyText));
        if (confirmed) confirmedUntil.set(key, now() + ttlMs);
        return confirmed;
      } catch {
        return false;
      }
    },
  };
}
