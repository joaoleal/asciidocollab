import type {
  RepositoryWebhookRegistrar,
  WebhookDeregistrationOutcome,
  WebhookRegistrationOutcome,
} from '@asciidocollab/domain';
import { failureReasonForStatus, type ProviderApiClient } from './provider-api-client.js';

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
  return {
    async register(request): Promise<WebhookRegistrationOutcome> {
      const hooksUrl = api.hooksUrl(request.remoteUrl);
      if (hooksUrl === null) return { ok: false, reason: 'unsupported_remote' };
      const response = await client.send({
        method: 'POST',
        url: hooksUrl,
        remoteUrl: request.remoteUrl,
        token: request.credential.token,
        serverUrl: request.credential.serverUrl ?? null,
        ...(api.headers ? { headers: api.headers } : {}),
        body: api.registrationBody(request.callbackUrl, request.secret),
      });
      if (response.kind === 'failed') return { ok: false, reason: response.reason };
      if (response.status < 200 || response.status >= 300) {
        return { ok: false, reason: failureReasonForStatus(response.status) };
      }
      const providerHookId = api.hookIdFrom(response.body);
      return providerHookId === null ? { ok: false, reason: 'provider_rejected' } : { ok: true, providerHookId };
    },

    async deregister(request): Promise<WebhookDeregistrationOutcome> {
      const hooksUrl = api.hooksUrl(request.remoteUrl);
      if (hooksUrl === null) return { ok: false, reason: 'unsupported_remote' };
      const response = await client.send({
        method: 'DELETE',
        url: api.hookUrl(hooksUrl, request.providerHookId),
        remoteUrl: request.remoteUrl,
        token: request.credential.token,
        serverUrl: request.credential.serverUrl ?? null,
        ...(api.headers ? { headers: api.headers } : {}),
      });
      if (response.kind === 'failed') return { ok: false, reason: response.reason };
      // A hook the provider no longer has is exactly the outcome deregistration wants.
      if ((response.status >= 200 && response.status < 300) || response.status === 404) return { ok: true };
      return { ok: false, reason: failureReasonForStatus(response.status) };
    },
  };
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
