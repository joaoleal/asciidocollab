import type { GitProvider } from '../../value-objects/project/git-provider';

/**
 * One inbound webhook HTTP request, as the delivery layer received it: header names lower-cased,
 * each header's first value only, and the body's exact bytes — a signature is computed over those
 * bytes, so they must never be re-serialized from a parsed object.
 */
export interface WebhookDelivery {
  /** Request headers keyed by lower-cased name. */
  readonly headers: Readonly<Record<string, string | undefined>>;
  /** The raw request body. */
  readonly rawBody: Uint8Array;
}

/**
 * What a verified delivery reported:
 * - `ping` — the provider testing the hook; nothing changed;
 * - `push` — refs were pushed. `refs` lists the full ref names (`refs/heads/main`), or is null when
 *   the payload named none the parser could read — treated as "something may have changed";
 * - `other` — any event this server does not act on.
 */
export type WebhookEvent =
  | { readonly kind: 'ping' }
  | { readonly kind: 'push'; readonly refs: readonly string[] | null }
  | { readonly kind: 'other' };

/** Checks that a delivery came from the provider holding the webhook's shared secret. */
export interface WebhookDeliveryVerifier {
  /**
   * Must compare in constant time and never throw on malformed input.
   *
   * @param delivery - The inbound request.
   * @param secret - The webhook's shared secret.
   * @returns True only when the delivery proves knowledge of `secret`.
   */
  verify(delivery: WebhookDelivery, secret: string): boolean;
}

/** Reads what a (verified) delivery reported. */
export interface WebhookEventParser {
  /**
   * Never throws: an unreadable payload yields `other`, or `push` with null refs for a push event.
   *
   * @param delivery - The inbound request.
   * @returns The event it reported.
   */
  parse(delivery: WebhookDelivery): WebhookEvent;
}

/** One provider's pair of delivery collaborators: how it signs deliveries, and how it shapes them. */
export interface WebhookProviderAdapter {
  /** Verifies the provider's signature or token scheme. */
  readonly verifier: WebhookDeliveryVerifier;
  /** Parses the provider's event headers and payloads. */
  readonly parser: WebhookEventParser;
}

/**
 * Chooses a provider's delivery adapter — a new provider is a new adapter plus a registry entry.
 */
export interface WebhookProviderAdapterRegistry {
  /**
   * Looks up the verifier and parser for deliveries from this provider.
   *
   * @param provider - The provider the delivery URL named.
   * @returns Its adapter, or undefined when webhooks are not supported for it.
   */
  forProvider(provider: GitProvider): WebhookProviderAdapter | undefined;
}
