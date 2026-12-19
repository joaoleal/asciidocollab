import type { GitProvider } from '../../value-objects/project/git-provider';
import type { ProjectId } from '../../value-objects/ids/project-id';
import type { RepositoryWebhookFailureReason } from '../../types/repository-webhook';

/**
 * Why a provider registration or deregistration did not happen — every
 * {@link RepositoryWebhookFailureReason} a provider call itself can produce (the server-side reasons,
 * a missing public URL or credential, are decided before any provider is called).
 */
export type WebhookProviderFailureReason = Exclude<
  RepositoryWebhookFailureReason,
  'webhooks_disabled' | 'credential_missing' | 'hook_missing'
>;

/**
 * A provider call that did not do what was asked: why, and — when the provider explained itself in
 * its answer — its own words, so an administrator can see, for example, that Bitbucket refused the
 * callback URL as "Not an allowed webhook destination". The detail is stripped of control characters
 * and of the credential and secret the call carried, and bounded in length, before it gets here.
 */
export interface WebhookProviderFailure {
  /** Always false: the discriminant of every provider outcome. */
  readonly ok: false;
  /** The category the UI words its advice by. */
  readonly reason: WebhookProviderFailureReason;
  /** The provider's explanation, sanitised; absent when it gave none. */
  readonly detail?: string;
}

/** The decrypted credential a registrar authenticates to the provider's API with. Never logged. */
export interface WebhookProviderCredential {
  /** The plaintext access token. */
  readonly token: string;
  /** The account username stored with the token, or null when the provider takes none. */
  readonly accountUsername: string | null;
  /**
   * The Bitbucket Data Center server base URL stored with the credential, or null for every other
   * provider (or absent). A Data Center registrar calls that server's REST API, under the same
   * per-connection egress exemption the git operations use.
   */
  readonly serverUrl?: string | null;
}

/** Everything a registrar needs to create a push webhook on the provider. */
export interface WebhookRegistrationRequest {
  /** The repository's remote URL — the registrar derives the provider API resource from it. */
  readonly remoteUrl: string;
  /** The public URL the provider must deliver push events to. */
  readonly callbackUrl: string;
  /** The shared secret the provider signs (or sends with) every delivery. Never logged. */
  readonly secret: string;
  /** The credential to authenticate the API call with. */
  readonly credential: WebhookProviderCredential;
}

/** Everything a registrar needs to delete a push webhook it created. */
export interface WebhookDeregistrationRequest {
  /** The repository's remote URL. */
  readonly remoteUrl: string;
  /** The provider's id for the hook, as returned at registration. */
  readonly providerHookId: string;
  /** The credential to authenticate the API call with. */
  readonly credential: WebhookProviderCredential;
}

/** Everything a registrar needs to find the hooks already delivering to one callback URL. */
export interface WebhookLookupRequest {
  /** The repository's remote URL. */
  readonly remoteUrl: string;
  /** The delivery URL to match exactly against each hook's configured URL. */
  readonly callbackUrl: string;
  /** The credential to authenticate the API call with. */
  readonly credential: WebhookProviderCredential;
}

/** Everything a registrar needs to check that one hook still exists. */
export type WebhookVerificationRequest = WebhookDeregistrationRequest;

/**
 * The hooks found delivering to a callback URL (possibly none), or why the provider could not be
 * asked. Only the first page of the repository's hooks is read, at the provider's largest page size.
 */
export type WebhookLookupOutcome =
  | { readonly ok: true; readonly providerHookIds: readonly string[] }
  | WebhookProviderFailure;

/** Whether the provider still has a hook, or why it could not be asked. */
export type WebhookVerificationOutcome =
  | { readonly ok: true; readonly exists: boolean }
  | WebhookProviderFailure;

/** The outcome of a registration: the provider's hook id, or why there is none. */
export type WebhookRegistrationOutcome =
  | { readonly ok: true; readonly providerHookId: string }
  | WebhookProviderFailure;

/** The outcome of a deregistration. A hook the provider no longer has counts as removed. */
export type WebhookDeregistrationOutcome =
  | { readonly ok: true }
  | WebhookProviderFailure;

/**
 * Creates and deletes a repository's push webhook through ONE provider's REST API. Each provider has
 * its own implementation; they run only in the process allowed to reach a provider (the git worker),
 * under its egress allowlist and SSRF guard. Implementations never throw for a provider-side failure
 * — they report it as an outcome, so the caller can record why and keep polling.
 */
export interface RepositoryWebhookRegistrar {
  /**
   * Creates the push webhook on the provider, pointing at the callback URL and signed with the secret.
   *
   * @param request - What to register, and with which credential.
   * @returns The provider's hook id, or the reason the registration did not happen.
   */
  register(request: WebhookRegistrationRequest): Promise<WebhookRegistrationOutcome>;

  /**
   * Deletes a previously registered hook from the provider.
   *
   * @param request - Which hook to delete, and with which credential.
   * @returns Success (including a hook already gone), or why it could not be deleted.
   */
  deregister(request: WebhookDeregistrationRequest): Promise<WebhookDeregistrationOutcome>;

  /**
   * Lists the repository's hooks whose delivery URL is exactly the callback URL — how a registration
   * adopts a hook an earlier attempt created but never recorded (a crash between the provider call
   * and the save), and how a deleted project's hooks are found without their ids.
   *
   * @param request - Which callback URL to look for, and with which credential.
   * @returns The matching hooks' ids, or why the provider could not be asked.
   */
  findHooks(request: WebhookLookupRequest): Promise<WebhookLookupOutcome>;

  /**
   * Asks the provider whether a registered hook still exists.
   *
   * @param request - Which hook to look up, and with which credential.
   * @returns Whether it exists (a 404 means it does not), or why the provider could not be asked.
   */
  verify(request: WebhookVerificationRequest): Promise<WebhookVerificationOutcome>;
}

/**
 * Chooses the registrar for a provider — the open/closed seam: supporting webhooks for one more
 * provider means one more registrar and one more registry entry, never a branch in a use case.
 */
export interface RepositoryWebhookRegistrarRegistry {
  /**
   * Looks up the registrar that speaks this provider's REST API.
   *
   * @param provider - The repository's provider.
   * @returns Its registrar, or undefined when webhooks are not supported for it.
   */
  forProvider(provider: GitProvider): RepositoryWebhookRegistrar | undefined;
}

/**
 * The API-side view of deregistration: asks the process that may reach providers to delete a
 * project's webhook, before the credential that authenticates the deletion is removed.
 */
export interface RepositoryWebhookDeregistrar {
  /**
   * Best-effort: resolves whether or not the provider hook could be deleted.
   *
   * @param projectId - The project being disconnected.
   * @returns Resolves once the attempt is over.
   */
  deregister(projectId: ProjectId): Promise<void>;
}
