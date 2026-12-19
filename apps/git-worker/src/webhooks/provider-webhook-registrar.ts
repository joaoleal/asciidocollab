import type {
  RepositoryWebhookRegistrar,
  WebhookDeregistrationOutcome,
  WebhookLookupOutcome,
  WebhookProviderCredential,
  WebhookProviderFailure,
  WebhookRegistrationOutcome,
  WebhookVerificationOutcome,
} from '@asciidocollab/domain';
import {
  failureReasonForStatus,
  type ProviderApiClient,
  type ProviderApiRequest,
  type ProviderApiResponse,
} from './provider-api-client.js';
import { providerRefusalDetail } from './provider-refusal-detail.js';

/**
 * The most listing pages a lookup reads (at 100 hooks a page, 2,000 hooks). A repository with more is
 * reported as `too_many_hooks` — no hook is created, because a match on an unread page would make the
 * new one a duplicate.
 */
export const MAX_HOOK_LISTING_PAGES = 20;

/** One answered page of a hook listing, as {@link ProviderWebhookApi.nextListUrl} reads it. */
export interface HookListingPage {
  /** The parsed JSON body. */
  readonly body: unknown;
  /** The response headers, names in lower case. */
  readonly headers: Readonly<Record<string, string>>;
}

/** One hook as a provider lists it: its id and the URL it delivers to. */
export interface ListedHook {
  /** The provider's id for the hook. */
  readonly id: string;
  /** The URL the hook delivers to. */
  readonly callbackUrl: string;
}

/** One place a repository's hook collection may be (see {@link ProviderWebhookApi.hooksUrlCandidates}). */
export interface HooksLocationCandidate {
  /** The hook collection's URL if the repository is here. */
  readonly hooksUrl: string;
  /** The repository's own API URL there, which answers 2xx only if it is. */
  readonly projectUrl: string;
}

/**
 * Everything that differs between providers' webhook REST APIs — where a repository's hooks live,
 * what a creation request looks like, and where the new hook's id is in the answer. The common
 * call-and-interpret flow is {@link createProviderWebhookRegistrar}'s; a provider only describes
 * its API.
 */
export interface ProviderWebhookApi {
  /**
   * Locates the repository's hook collection.
   *
   * @param remoteUrl - The repository's remote URL.
   * @returns The URL of the repository's hook collection, or null when the remote does not name a
   *   repository this provider's API can address.
   */
  hooksUrl(remoteUrl: string): string | null;
  /**
   * Lists every place the repository's hook collection may be, most likely first, for a provider
   * whose remote URL alone cannot tell (a self-managed GitLab served under a sub-path such as
   * `https://host/gitlab/group/project.git`, whose API is `https://host/gitlab/api/v4`). The first
   * candidate is used as is; only when the provider answers 404 there does the registrar ask each
   * other candidate's project, remembering the first that answers. Omitted when
   * {@link hooksUrl} is always right.
   *
   * @param remoteUrl - The repository's remote URL.
   * @returns The candidates, each with the URL of the project it addresses; empty when the remote
   *   names no repository this provider's API can address.
   */
  hooksUrlCandidates?(remoteUrl: string): readonly HooksLocationCandidate[];
  /**
   * Locates one hook in the collection.
   *
   * @param hooksUrl - The collection URL {@link hooksUrl} returned.
   * @param providerHookId - The id the provider gave the hook.
   * @returns The URL of that one hook.
   */
  hookUrl(hooksUrl: string, providerHookId: string): string;
  /**
   * Shapes the request that creates a push webhook.
   *
   * @param callbackUrl - Where deliveries must go.
   * @param secret - The shared secret deliveries are signed with.
   * @returns The JSON body that creates a push-only webhook.
   */
  registrationBody(callbackUrl: string, secret: string): unknown;
  /**
   * Finds the new hook's id in the provider's answer.
   *
   * @param body - The parsed JSON of a successful creation response.
   * @returns The new hook's id, or null when the answer does not carry one.
   */
  hookIdFrom(body: unknown): string | null;
  /**
   * Locates the first page of the repository's hooks, at the provider's largest page size.
   *
   * @param hooksUrl - The collection URL {@link hooksUrl} returned.
   * @returns The listing URL.
   */
  listUrl(hooksUrl: string): string;
  /**
   * Reads the hooks out of a listing answer.
   *
   * @param body - The parsed JSON of a successful listing response.
   * @returns Each hook's id and delivery URL (entries without both are skipped), or null when the
   *   answer is not a listing at all.
   */
  listedHooks(body: unknown): ListedHook[] | null;
  /**
   * Locates the listing's next page, the way the provider paginates (a `Link` header, a page number
   * header, a `next` link or a start offset in the body).
   *
   * @param currentUrl - The URL the page was read from.
   * @param page - The page's body and headers.
   * @returns The next page's URL, or null on the last page.
   */
  nextListUrl(currentUrl: string, page: HookListingPage): string | null;
  /** Extra headers every call to this provider carries. */
  readonly headers?: Readonly<Record<string, string>>;
}

/**
 * Builds a registrar for one provider from its API description.
 *
 * @param api - The provider's webhook REST API.
 * @param client - Sends the calls under the egress allowlist and SSRF guard.
 * @returns The provider's registrar.
 */
export function createProviderWebhookRegistrar(api: ProviderWebhookApi, client: ProviderApiClient): RepositoryWebhookRegistrar {
  /** Sends one call for a repository with its credential and the provider's own headers. */
  function send(
    call: Pick<ProviderApiRequest, 'method' | 'url' | 'body'>,
    remoteUrl: string,
    credential: WebhookProviderCredential,
  ): ReturnType<ProviderApiClient['send']> {
    return client.send({
      ...call,
      remoteUrl,
      token: credential.token,
      serverUrl: credential.serverUrl ?? null,
      ...(api.headers ? { headers: api.headers } : {}),
    });
  }

  /** Where each remote's hooks were found under a sub-path, so the candidates are asked once per worker. */
  const locatedHooks = new Map<string, string>();

  /**
   * Makes one call against the repository's hook collection. The collection is where
   * {@link ProviderWebhookApi.hooksUrl} says, or where an earlier call found it. When the provider
   * answers 404 there and the remote leaves room for a sub-path, every other candidate's project is
   * asked in turn; the first that answers is remembered and the call is made again there. Otherwise
   * the first answer stands, so the common case costs no extra request.
   */
  async function atHooks(
    remoteUrl: string,
    credential: WebhookProviderCredential,
    call: (hooksUrl: string) => Promise<ProviderApiResponse>,
  ): Promise<{ readonly hooksUrl: string; readonly response: ProviderApiResponse } | null> {
    const known = locatedHooks.get(remoteUrl);
    const candidates = known === undefined ? (api.hooksUrlCandidates?.(remoteUrl) ?? []) : [];
    const hooksUrl = known ?? candidates[0]?.hooksUrl ?? api.hooksUrl(remoteUrl);
    if (hooksUrl === null) return null;
    const response = await call(hooksUrl);
    if (response.kind !== 'answered' || response.status !== 404) return { hooksUrl, response };
    for (const candidate of candidates.slice(1)) {
      const project = await send({ method: 'GET', url: candidate.projectUrl }, remoteUrl, credential);
      if (project.kind !== 'answered' || (project.status !== 404 && (project.status < 200 || project.status >= 300))) break;
      if (project.status === 404) continue;
      locatedHooks.set(remoteUrl, candidate.hooksUrl);
      return { hooksUrl: candidate.hooksUrl, response: await call(candidate.hooksUrl) };
    }
    return { hooksUrl, response };
  }

  return {
    async register(request): Promise<WebhookRegistrationOutcome> {
      const located = await atHooks(request.remoteUrl, request.credential, (hooksUrl) =>
        send(
          { method: 'POST', url: hooksUrl, body: api.registrationBody(request.callbackUrl, request.secret) },
          request.remoteUrl,
          request.credential,
        ),
      );
      if (located === null) return { ok: false, reason: 'unsupported_remote' };
      const { response } = located;
      if (response.kind === 'failed') return { ok: false, reason: response.reason };
      if (response.status < 200 || response.status >= 300) {
        return refusedBy(response.status, response.body, [request.credential.token, request.secret]);
      }
      const providerHookId = api.hookIdFrom(response.body);
      return providerHookId === null ? { ok: false, reason: 'provider_rejected' } : { ok: true, providerHookId };
    },

    async deregister(request): Promise<WebhookDeregistrationOutcome> {
      const located = await atHooks(request.remoteUrl, request.credential, (hooksUrl) =>
        send({ method: 'DELETE', url: api.hookUrl(hooksUrl, request.providerHookId) }, request.remoteUrl, request.credential),
      );
      if (located === null) return { ok: false, reason: 'unsupported_remote' };
      const { response } = located;
      if (response.kind === 'failed') return { ok: false, reason: response.reason };
      // A hook the provider no longer has is exactly the outcome deregistration wants.
      if ((response.status >= 200 && response.status < 300) || response.status === 404) return { ok: true };
      return refusedBy(response.status, response.body, [request.credential.token]);
    },

    async findHooks(request): Promise<WebhookLookupOutcome> {
      const located = await atHooks(request.remoteUrl, request.credential, (hooksUrl) =>
        send({ method: 'GET', url: api.listUrl(hooksUrl) }, request.remoteUrl, request.credential),
      );
      if (located === null) return { ok: false, reason: 'unsupported_remote' };
      const { hooksUrl } = located;
      let response = located.response;
      const matching: string[] = [];
      let url = api.listUrl(hooksUrl);
      for (let page = 0; page < MAX_HOOK_LISTING_PAGES; page += 1) {
        if (page > 0) response = await send({ method: 'GET', url }, request.remoteUrl, request.credential);
        if (response.kind === 'failed') return { ok: false, reason: response.reason };
        if (response.status < 200 || response.status >= 300) {
          return refusedBy(response.status, response.body, [request.credential.token]);
        }
        const hooks = api.listedHooks(response.body);
        // An answer that is not a listing must not read as "no hooks": that would create a duplicate.
        if (hooks === null) return { ok: false, reason: 'provider_rejected' };
        for (const hook of hooks) if (hook.callbackUrl === request.callbackUrl) matching.push(hook.id);
        const next = api.nextListUrl(url, { body: response.body, headers: response.headers ?? {} });
        if (next === null) return { ok: true, providerHookIds: matching };
        // A next-page link is the provider's answer, not ours: it may only lead to the same API host
        // (the client then applies the egress rules to it like to any call).
        if (!sameOrigin(next, hooksUrl)) return { ok: false, reason: 'provider_rejected' };
        url = next;
      }
      return { ok: false, reason: 'too_many_hooks' };
    },

    async verify(request): Promise<WebhookVerificationOutcome> {
      const located = await atHooks(request.remoteUrl, request.credential, (hooksUrl) =>
        send({ method: 'GET', url: api.hookUrl(hooksUrl, request.providerHookId) }, request.remoteUrl, request.credential),
      );
      if (located === null) return { ok: false, reason: 'unsupported_remote' };
      const { response } = located;
      if (response.kind === 'failed') return { ok: false, reason: response.reason };
      if (response.status >= 200 && response.status < 300) return { ok: true, exists: true };
      // GitHub and GitLab also answer 404 to a token that lost admin rights. Reading that as "gone"
      // is safe: the re-registration that follows lists the hooks first and adopts the one still there.
      if (response.status === 404) return { ok: true, exists: false };
      return refusedBy(response.status, response.body, [request.credential.token]);
    },
  };
}

/**
 * A provider's refusal: the reason its status means, with the explanation its answer gave, if any —
 * already stripped of the credential and secret the call carried.
 */
function refusedBy(status: number, body: unknown, secrets: readonly string[]): WebhookProviderFailure {
  const detail = providerRefusalDetail(body, secrets);
  const reason = failureReasonForStatus(status);
  return detail === undefined ? { ok: false, reason } : { ok: false, reason, detail };
}

/** Whether `candidate` is an absolute URL on exactly `reference`'s scheme, host and port. */
function sameOrigin(candidate: string, reference: string): boolean {
  try {
    return new URL(candidate).origin === new URL(reference).origin;
  } catch {
    return false;
  }
}

/** Whether one `Link` parameter is a `rel` naming `next` among its (space-separated) relation types. */
function isNextRelation(parameter: string): boolean {
  const separator = parameter.indexOf('=');
  if (separator === -1 || parameter.slice(0, separator).trim().toLowerCase() !== 'rel') return false;
  const value = parameter.slice(separator + 1).trim().replaceAll('"', '');
  return value.toLowerCase().split(' ').includes('next');
}

/**
 * Reads the `rel="next"` target of an RFC 8288 `Link` header (GitHub, GitLab).
 *
 * @param headers - The response headers, names in lower case.
 * @returns The next page's URL, or null when the header names none.
 */
export function nextLinkFromHeader(headers: Readonly<Record<string, string>>): string | null {
  const link = headers.link;
  if (link === undefined) return null;
  for (const part of link.split(',')) {
    const [target, ...parameters] = part.split(';');
    const trimmed = target.trim();
    if (!trimmed.startsWith('<') || !trimmed.endsWith('>')) continue;
    if (parameters.some(isNextRelation)) return trimmed.slice(1, -1);
  }
  return null;
}

/**
 * Sets one query parameter on a URL, keeping the rest.
 *
 * @param url - The URL to change.
 * @param name - The parameter to set.
 * @param value - Its value.
 * @returns The URL with the parameter set.
 */
export function withQueryParameter(url: string, name: string, value: string): string {
  const parsed = new URL(url);
  parsed.searchParams.set(name, value);
  return parsed.toString();
}

/**
 * Reads the hooks out of a listing answer that is either a bare array (GitHub, GitLab) or a page
 * object holding them in `values` (Bitbucket Cloud and Data Center).
 *
 * @param body - The parsed JSON of a listing answer.
 * @param idKey - The member holding each hook's id.
 * @param callbackUrlOf - Reads a hook's delivery URL.
 * @returns The hooks, or null when the answer holds no list.
 */
export function hooksFromListing(
  body: unknown,
  idKey: string,
  callbackUrlOf: (hook: unknown) => unknown,
): ListedHook[] | null {
  const entries: unknown = Array.isArray(body) ? body : objectMember(body, 'values');
  if (!Array.isArray(entries)) return null;
  const hooks: ListedHook[] = [];
  for (const entry of entries) {
    const id = idMember(entry, idKey);
    const callbackUrl = callbackUrlOf(entry);
    if (id !== null && typeof callbackUrl === 'string') hooks.push({ id, callbackUrl });
  }
  return hooks;
}

/**
 * Reads one member of a JSON object.
 *
 * @param body - A parsed JSON value.
 * @param key - The member to read.
 * @returns Its value, or undefined when `body` is not an object.
 */
export function objectMember(body: unknown, key: string): unknown {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) return undefined;
  const value: unknown = Reflect.get(body, key);
  return value;
}

/**
 * Reads a JSON object member that providers return as a number or a string id.
 *
 * @param body - A parsed JSON response body.
 * @param key - The member holding the id.
 * @returns The id as a non-empty string, or null.
 */
export function idMember(body: unknown, key: string): string | null {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) return null;
  const value: unknown = Reflect.get(body, key);
  if (typeof value === 'number' && Number.isSafeInteger(value)) return String(value);
  if (typeof value === 'string' && value.length > 0) return value;
  return null;
}
