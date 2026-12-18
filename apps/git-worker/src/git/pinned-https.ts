import https, { type RequestOptions } from 'node:https';
import { isIP } from 'node:net';
import { readFile } from 'node:fs/promises';
import { getCACertificates, rootCertificates, setDefaultCACertificates } from 'node:tls';
import type { LookupAddress } from 'node:dns';

/** Responses larger than this are not read — no answer this worker expects comes close. */
const MAX_RESPONSE_BYTES = 1024 * 1024;

/** One HTTPS request sent to an address this worker already resolved and vetted. */
export interface PinnedHttpsRequest {
  /** The absolute `https:` URL; its host is presented for SNI and certificate verification. */
  readonly url: string;
  /** The vetted address to connect to, whatever DNS would answer for the URL's host now. */
  readonly address: string;
  /** The HTTP method. */
  readonly method: 'GET' | 'POST' | 'DELETE';
  /** Request headers. */
  readonly headers?: Readonly<Record<string, string>>;
  /** A request body, or none. */
  readonly body?: string;
  /** Abandons the request after this long. */
  readonly timeoutMs: number;
}

/** What a pinned request answered: its status and body text (cut off past 1 MiB). */
export interface PinnedHttpsResponse {
  /** The HTTP status. */
  readonly status: number;
  /** The response body, or empty when it was larger than the limit. */
  readonly bodyText: string;
  /** The response headers, names in lower case (a repeated header's values joined with `, `). */
  readonly headers?: Readonly<Record<string, string>>;
}

/**
 * Flattens Node's response headers to one string per lower-cased name.
 *
 * @param headers - The headers Node parsed.
 * @returns Each header's value, repeated values joined with `, `.
 */
function flattenHeaders(headers: Readonly<Record<string, string | string[] | undefined>>): Record<string, string> {
  const flat: Record<string, string> = {};
  for (const [name, value] of Object.entries(headers)) {
    if (value !== undefined) flat[name.toLowerCase()] = Array.isArray(value) ? value.join(', ') : value;
  }
  return flat;
}

/** Sends one {@link PinnedHttpsRequest}; rejects on any transport or TLS failure. */
export type PinnedHttpsTransport = (request: PinnedHttpsRequest) => Promise<PinnedHttpsResponse>;

/**
 * The trust store for pinned requests: the platform's roots plus the operator's private CA bundle
 * (`ASCIIDOCOLLAB_GIT_CA_BUNDLE_PATH`) — the same CAs git itself trusts. Node's `ca` option REPLACES
 * the default roots, so they are listed explicitly.
 *
 * @param caBundlePath - The configured CA bundle path, or null/empty for none.
 * @returns The certificate list to verify servers against.
 */
export async function loadTrustedCertificates(caBundlePath: string | null): Promise<readonly string[]> {
  if (caBundlePath === null || caBundlePath.length === 0) return rootCertificates;
  return [...rootCertificates, await readFile(caBundlePath, 'utf8')];
}

/**
 * Adds the operator's private CA bundle (`ASCIIDOCOLLAB_GIT_CA_BUNDLE_PATH`) to the CAs every TLS client
 * of this process trusts when it names none of its own — Node's `fetch` above all, which the provider
 * API calls to a public host use. Without it those calls trust the platform's roots alone while git
 * trusts the bundle. The CAs already trusted by default (`NODE_EXTRA_CA_CERTS` included) are kept.
 *
 * @param caBundlePath - The configured CA bundle path, or null/empty for none (nothing changes).
 * @returns Resolves once the bundle is trusted.
 * @throws {Error} When the bundle cannot be read.
 */
export async function trustCaBundleForProviderCalls(caBundlePath: string | null): Promise<void> {
  if (caBundlePath === null || caBundlePath.length === 0) return;
  setDefaultCACertificates([...getCACertificates('default'), await readFile(caBundlePath, 'utf8')]);
}

/** The IP family of a literal, as `dns.lookup` reports it. */
function familyOf(address: string): 4 | 6 {
  return address.includes(':') ? 6 : 4;
}

/**
 * The options of an HTTPS request that connects to an ALREADY-VETTED address, so the connection cannot
 * be steered elsewhere by a second DNS answer (DNS rebinding): the socket's hostname lookup is
 * replaced by one that only ever returns `address`. A URL that names an IP address involves no lookup and
 * is connected to as it is. TLS is still verified against the URL's own host name or address.
 *
 * @param url - The absolute `https:` URL to request.
 * @param address - The vetted address to connect to.
 * @param trustedCertificates - The certificates to verify the server against.
 * @returns The options naming the target and its trust; the caller adds method, headers and timeout.
 * @throws {Error} If the URL is not HTTPS.
 */
export function pinnedHttpsOptions(url: URL, address: string, trustedCertificates: readonly string[]): RequestOptions {
  if (url.protocol !== 'https:') throw new Error('Pinned requests are HTTPS only');
  const family = familyOf(address);
  const pinnedLookup = (
    _hostname: string,
    options: { all?: boolean },
    callback: (error: Error | null, address: string | LookupAddress[], family?: number) => void,
  ): void => {
    if (options.all) callback(null, [{ address, family }]);
    else callback(null, address, family);
  };
  // A URL writes an IPv6 literal in brackets, a certificate does not.
  const hostname = url.hostname.startsWith('[') ? url.hostname.slice(1, -1) : url.hostname;
  return {
    protocol: 'https:',
    hostname,
    port: url.port === '' ? 443 : Number(url.port),
    path: `${url.pathname}${url.search}`,
    // Only a DNS name may be sent as the server name; an address is verified against `hostname`.
    servername: isIP(hostname) === 0 ? hostname : undefined,
    ca: [...trustedCertificates],
    rejectUnauthorized: true,
    lookup: pinnedLookup,
    agent: false,
  };
}

/**
 * Builds the transport that sends an HTTPS request to an ALREADY-VETTED address (see
 * {@link pinnedHttpsOptions}). Redirects are never followed (Node's `https` does not follow them at
 * all), and the body is capped.
 *
 * @param trustedCertificates - The certificates to verify the server against (see
 *   {@link loadTrustedCertificates}).
 * @returns A sender that rejects on any transport or TLS failure and resolves with status and body.
 */
export function createPinnedHttpsTransport(trustedCertificates: readonly string[]): PinnedHttpsTransport {
  return (request) =>
    new Promise((resolve, reject) => {
      const outgoing = https.request(
        {
          ...pinnedHttpsOptions(new URL(request.url), request.address, trustedCertificates),
          method: request.method,
          headers: request.headers,
          timeout: request.timeoutMs,
        },
        (response) => {
          const chunks: Buffer[] = [];
          let size = 0;
          let oversized = false;
          response.on('data', (chunk: Buffer) => {
            size += chunk.length;
            if (size > MAX_RESPONSE_BYTES) {
              oversized = true;
              response.destroy();
              return;
            }
            chunks.push(chunk);
          });
          const finish = (): void =>
            resolve({
              status: response.statusCode ?? 0,
              bodyText: oversized ? '' : Buffer.concat(chunks).toString('utf8'),
              headers: flattenHeaders(response.headers),
            });
          response.on('end', finish);
          response.on('close', finish);
          response.on('error', reject);
        },
      );
      outgoing.on('timeout', () => outgoing.destroy(new Error('Pinned request timed out')));
      outgoing.on('error', reject);
      if (request.body !== undefined) outgoing.write(request.body);
      outgoing.end();
    });
}
