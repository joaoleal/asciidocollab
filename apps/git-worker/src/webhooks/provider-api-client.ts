import type { WebhookProviderFailureReason } from '@asciidocollab/domain';
import type { RemoteEgressGuard } from '../git/remote-egress-guard.js';
import type { PinnedHttpsTransport } from '../git/pinned-https.js';
import {
  assertRemoteHostAllowed,
  extractRemoteHost,
  isEgressPolicyRefusal,
  isHostAllowed,
  type HostAddressResolver,
} from '../git/egress-allowlist.js';

/** One provider REST call a registrar makes. */
export interface ProviderApiRequest {
  /** The HTTP method. */
  readonly method: 'GET' | 'POST' | 'DELETE';
  /** The absolute API URL. */
  readonly url: string;
  /**
   * The repository's remote URL. The call is permitted only when the remote's host is on the egress
   * allowlist — the API host is the remote's own host or an operator-configured API URL for it.
   */
  readonly remoteUrl: string;
  /** The access token, sent as a Bearer token. Never logged. */
  readonly token: string;
  /**
   * The Bitbucket Data Center server the connection named, or null/omitted. When set, the call goes
   * through that server's per-connection exemption (see `RemoteEgressGuard`) — the API URL must be
   * under it, and the connection is pinned to the vetted address.
   */
  readonly serverUrl?: string | null;
  /** Provider-specific request headers (content negotiation, API version). */
  readonly headers?: Readonly<Record<string, string>>;
  /** A JSON request body, or none. */
  readonly body?: unknown;
}

/**
 * What came of a provider REST call: the provider's answer, or why it was never received.
 * `refused` and `unreachable` carry the failure reason the caller records.
 */
export type ProviderApiResponse =
  | {
      readonly kind: 'answered';
      readonly status: number;
      readonly body: unknown;
      /** The response headers, names in lower case; absent when the transport reported none. */
      readonly headers?: Readonly<Record<string, string>>;
    }
  | { readonly kind: 'failed'; readonly reason: WebhookProviderFailureReason };

/** Sends provider REST calls under the worker's egress allowlist and SSRF guard. */
export interface ProviderApiClient {
  /**
   * Never throws: a refused, unreachable or timed-out call is reported as `failed`.
   *
   * @param request - The call to make.
   * @returns The provider's status and parsed JSON body, or why there is none.
   */
  send(request: ProviderApiRequest): Promise<ProviderApiResponse>;
}

/** Everything {@link createProviderApiClient} needs. */
export interface ProviderApiClientOptions {
  /** The worker's egress allowlist (`git.egress.allowedHosts`). */
  readonly allowedHosts: readonly string[];
  /** Development-only hosts allowed to resolve to loopback (see `devLoopbackRemoteHosts`). */
  readonly loopbackExemptHosts: readonly string[];
  /** Per-call timeout. */
  readonly timeoutMs: number;
  /** Hostname resolution for the SSRF guard; real DNS by default. */
  readonly resolveHost?: HostAddressResolver;
  /** The fetch implementation; the global one by default. */
  readonly fetchImpl?: typeof fetch;
  /**
   * Admits a connection's own Data Center server and the administrator's internal servers; omitted
   * means neither is reached.
   */
  readonly egressGuard?: RemoteEgressGuard;
  /** Sends a call to a vetted address (the user-named and internal server paths). */
  readonly pinnedTransport?: PinnedHttpsTransport;
}

/** The identifying User-Agent every provider call carries (GitHub rejects calls without one). */
const USER_AGENT = 'asciidocollab-git-worker';

/**
 * Responses larger than this are not parsed — no registration answer comes close, and a full page of
 * a hundred hooks stays well under it.
 */
const MAX_RESPONSE_BYTES = 4 * 1024 * 1024;

async function readJson(response: Response): Promise<unknown> {
  return parseJsonText(await response.text());
}

function parseJsonText(text: string): unknown {
  if (text.length === 0 || text.length > MAX_RESPONSE_BYTES) return undefined;
  try {
    const parsed: unknown = JSON.parse(text);
    return parsed;
  } catch {
    return undefined;
  }
}

/**
 * Builds the client every webhook registrar calls its provider through. Before any connection:
 * the repository's remote host must be on the egress allowlist (the same rule every git network
 * operation obeys), and the API URL's host must resolve only to public addresses (the DNS-rebinding
 * guard). A connection that named its Bitbucket Data Center server is instead sent through that
 * server's per-connection exemption, pinned to the vetted address. Redirects are never followed — a provider API that redirects is treated as a rejection,
 * so a redirect cannot carry the token to another host. Like the git path, the resolved address is
 * checked rather than pinned; the residual DNS-rebinding window between check and connect is the
 * same one `assertRemoteHostAllowed` documents.
 *
 * @param options - The egress policy, timeout and (for tests) resolver and fetch.
 * @returns A client that refuses, rather than throws, on any egress or transport failure.
 */
export function createProviderApiClient(options: ProviderApiClientOptions): ProviderApiClient {
  const fetchImpl = options.fetchImpl ?? fetch;

  return {
    async send(request) {
      if (request.serverUrl !== null && request.serverUrl !== undefined) {
        const viaUserServer = await sendToUserServer(request, request.serverUrl, options);
        if (viaUserServer !== null) return viaUserServer;
      }
      const remoteHost = extractRemoteHost(request.remoteUrl);
      const apiHost = extractRemoteHost(request.url);
      if (remoteHost === null || apiHost === null || !isHostAllowed(remoteHost, options.allowedHosts)) {
        return { kind: 'failed', reason: 'host_not_allowed' };
      }
      const viaInternalHost = await sendToInternalHost(request, options);
      if (viaInternalHost !== null) return viaInternalHost;
      try {
        await assertRemoteHostAllowed(request.url, [apiHost], options.resolveHost, options.loopbackExemptHosts);
      } catch (error) {
        return { kind: 'failed', reason: isEgressPolicyRefusal(error) ? 'host_not_allowed' : 'provider_unreachable' };
      }

      const headers = requestHeaders(request);

      try {
        const response = await fetchImpl(request.url, {
          method: request.method,
          headers,
          body: request.body === undefined ? undefined : JSON.stringify(request.body),
          redirect: 'manual',
          signal: AbortSignal.timeout(options.timeoutMs),
        });
        return {
          kind: 'answered',
          status: response.status,
          body: await readJson(response),
          headers: Object.fromEntries(response.headers.entries()),
        };
      } catch {
        return { kind: 'failed', reason: 'provider_unreachable' };
      }
    },
  };
}

/** Whether `apiUrl` is the server base itself or a path under it (same origin, segment boundary). */
function isUnderServer(apiUrl: string, serverUrl: string): boolean {
  return apiUrl.startsWith(`${serverUrl}/`);
}

/**
 * Sends a call to a connection's own Data Center server through its exemption: the API URL must be
 * under that server, the guard admits (and probes) it, and the request goes to the vetted address.
 * Returns null when the administrator switched user-named servers off, so the caller falls back to
 * the allowlist path.
 */
async function sendToUserServer(
  request: ProviderApiRequest,
  serverUrl: string,
  options: ProviderApiClientOptions,
): Promise<ProviderApiResponse | null> {
  if (options.egressGuard === undefined || options.pinnedTransport === undefined) return null;
  if (!isUnderServer(request.url, serverUrl)) return { kind: 'failed', reason: 'host_not_allowed' };
  let admitted;
  try {
    admitted = await options.egressGuard.admitUserServerForApi(request.remoteUrl, serverUrl);
  } catch (error) {
    return { kind: 'failed', reason: isEgressPolicyRefusal(error) ? 'host_not_allowed' : 'provider_unreachable' };
  }
  if (admitted === null) return null;
  return sendPinned(request, admitted.addresses[0], options.pinnedTransport, options.timeoutMs);
}

/**
 * Sends a call whose API host the administrator listed as an internal server: the guard vets every
 * address the host resolves to (private networks allowed, loopback, link-local and metadata never) and
 * the request goes to a vetted address. Returns null when the host is not internal, so the caller
 * uses the public allowlist path.
 */
async function sendToInternalHost(
  request: ProviderApiRequest,
  options: ProviderApiClientOptions,
): Promise<ProviderApiResponse | null> {
  if (options.egressGuard === undefined || options.pinnedTransport === undefined) return null;
  let admitted;
  try {
    admitted = await options.egressGuard.admitInternalHostForApi(request.url);
  } catch (error) {
    return { kind: 'failed', reason: isEgressPolicyRefusal(error) ? 'host_not_allowed' : 'provider_unreachable' };
  }
  if (admitted === null) return null;
  return sendPinned(request, admitted.addresses[0], options.pinnedTransport, options.timeoutMs);
}

/** The headers of every provider call: content negotiation, the User-Agent, and the Bearer token. */
function requestHeaders(request: ProviderApiRequest): Record<string, string> {
  const headers: Record<string, string> = {
    Accept: 'application/json',
    'User-Agent': USER_AGENT,
    ...request.headers,
    Authorization: `Bearer ${request.token}`,
  };
  if (request.body !== undefined) headers['Content-Type'] = 'application/json';
  return headers;
}

/** Sends a call to one vetted address; a transport or TLS failure is `provider_unreachable`. */
async function sendPinned(
  request: ProviderApiRequest,
  address: string,
  transport: PinnedHttpsTransport,
  timeoutMs: number,
): Promise<ProviderApiResponse> {
  try {
    const response = await transport({
      url: request.url,
      address,
      method: request.method,
      headers: requestHeaders(request),
      ...(request.body === undefined ? {} : { body: JSON.stringify(request.body) }),
      timeoutMs,
    });
    return {
      kind: 'answered',
      status: response.status,
      body: parseJsonText(response.bodyText),
      ...(response.headers === undefined ? {} : { headers: response.headers }),
    };
  } catch {
    return { kind: 'failed', reason: 'provider_unreachable' };
  }
}

/**
 * The failure reason a provider's non-success status means. 401/403 — and 404, which GitHub and
 * GitLab answer for a repository the token may read but not administer — mean the token may not
 * manage the repository's webhooks; 429 and 5xx mean the provider is not answering usefully right
 * now; anything else (a 400/422 validation refusal, a 3xx redirect) is a rejection.
 *
 * @param status - The provider's HTTP status.
 * @returns The reason to record.
 */
export function failureReasonForStatus(status: number): WebhookProviderFailureReason {
  if (status === 401 || status === 403 || status === 404) return 'insufficient_permission';
  if (status === 429 || status >= 500) return 'provider_unreachable';
  return 'provider_rejected';
}
