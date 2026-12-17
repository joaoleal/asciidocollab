/**
 * Where a repository's push webhook stands:
 * - `PENDING` — a registration is owed (never attempted, or re-armed after a credential rotation);
 * - `ACTIVE` — the provider accepted the webhook and will push change notifications to this server;
 * - `FAILED` — the last attempt did not register one; {@link RepositoryWebhookFailureReason} says why,
 *   and the repository stays on background polling until a retry succeeds.
 */
export type RepositoryWebhookStatus = 'PENDING' | 'ACTIVE' | 'FAILED';

/**
 * Why a repository has no active webhook, phrased so the UI can tell the user what would fix it:
 * - `webhooks_disabled` — this server has no public base URL configured, so no provider could reach it;
 * - `insufficient_permission` — the stored credential may not manage the repository's webhooks;
 * - `provider_rejected` — the provider refused the registration for another reason;
 * - `provider_unreachable` — the provider's API did not answer (network failure, timeout, 5xx);
 * - `host_not_allowed` — the provider's API host is refused by the egress allowlist or SSRF guard;
 * - `unsupported_remote` — the remote URL does not name a repository this provider's API can address;
 * - `credential_missing` — no stored credential to authenticate the registration with;
 * - `hook_missing` — a registered hook is gone from the provider (deleted there by someone); it is
 *   registered again on the next sweep;
 * - `too_many_hooks` — the repository has more hooks than one lookup reads, so whether one of them
 *   already delivers here is unknown and none is created (it would risk a duplicate).
 */
export type RepositoryWebhookFailureReason =
  | 'webhooks_disabled'
  | 'insufficient_permission'
  | 'provider_rejected'
  | 'provider_unreachable'
  | 'host_not_allowed'
  | 'unsupported_remote'
  | 'credential_missing'
  | 'hook_missing'
  | 'too_many_hooks';

/** Every {@link RepositoryWebhookFailureReason}, for validating a stored value read back. */
export const REPOSITORY_WEBHOOK_FAILURE_REASONS: readonly RepositoryWebhookFailureReason[] = [
  'webhooks_disabled',
  'insufficient_permission',
  'provider_rejected',
  'provider_unreachable',
  'host_not_allowed',
  'unsupported_remote',
  'credential_missing',
  'hook_missing',
  'too_many_hooks',
];

/**
 * How a connected repository's remote changes reach this server: `webhook` when the provider pushes
 * a notification on every push, `polling` when the background refresh has to ask. `reason` explains a
 * `polling` mode — `pending` while a registration is still owed — and is null for `webhook`.
 */
export interface LiveUpdateMode {
  /** The mechanism keeping the repository's remote state current. */
  readonly mode: 'webhook' | 'polling';
  /** Why the repository is polled, or null when a webhook is active. */
  readonly reason: RepositoryWebhookFailureReason | 'pending' | null;
}
