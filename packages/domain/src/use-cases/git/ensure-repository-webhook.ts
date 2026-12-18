import { randomBytes, randomUUID } from 'node:crypto';
import { GitRepository } from '../../entities/git-repository';
import { RepositoryWebhook } from '../../entities/repository-webhook';
import { RepositoryWebhookId } from '../../value-objects/ids/repository-webhook-id';
import { GitProvider } from '../../value-objects/project/git-provider';
import { RepositoryWebhookRepository } from '../../ports/git/repository-webhook-repository';
import {
  RepositoryWebhookRegistrarRegistry,
  WebhookProviderFailure,
  WebhookProviderCredential,
} from '../../ports/git/repository-webhook-registrar';
import { DomainError } from '../../errors/domain-error';
import { Result } from '../../types/result';

/** Server-wide webhook settings {@link EnsureRepositoryWebhookUseCase} applies. */
export interface RepositoryWebhookSettings {
  /**
   * Builds the public delivery URL for a webhook, or is null when this server has no publicly
   * reachable base URL — then no provider could deliver to it, and webhooks are disabled.
   */
  readonly callbackUrlFor: ((provider: GitProvider, id: RepositoryWebhookId) => string) | null;
  /** The least time between two failed registration attempts for one repository. */
  readonly retryIntervalMs: number;
  /**
   * The least time between two checks that an active hook still exists on the provider; omitted
   * (or null) never checks.
   */
  readonly verifyIntervalMs?: number | null;
  /**
   * How long a registration claim lasts when its holder never releases it — comfortably longer than
   * the few provider calls a registration makes. Defaults to {@link DEFAULT_REGISTRATION_LEASE_MS}.
   */
  readonly registrationLeaseMs?: number;
}

/** Default {@link RepositoryWebhookSettings.registrationLeaseMs}: five minutes. */
export const DEFAULT_REGISTRATION_LEASE_MS = 5 * 60 * 1000;

/** Input for {@link EnsureRepositoryWebhookUseCase.execute}. */
export interface EnsureRepositoryWebhookInput {
  /** The connected repository to ensure a webhook for. */
  readonly repository: GitRepository;
  /**
   * Decrypts the repository's stored credential — called only when a provider call is actually
   * about to happen, so a sweep over repositories with nothing to do decrypts nothing.
   */
  readonly loadCredential: () => Promise<WebhookProviderCredential | null>;
  /** The current time. */
  readonly now: Date;
}

/** The shared secret's length in random bytes, hex-encoded to twice as many characters. */
const SECRET_BYTES = 32;

/**
 * Makes sure a connected repository has a push webhook when one is possible, and records why when
 * it is not — the repository then stays on background polling, and the UI can say why.
 *
 * Idempotent and cheap when there is nothing to do (an active webhook, or a failed one whose retry
 * is not yet due), so the background scheduler calls it for every repository on every sweep; that
 * one call site covers repositories connected, imported or initialized, and ones connected before
 * webhooks were enabled, without any of those flows knowing about webhooks.
 *
 * The webhook's id and secret are stored BEFORE the provider is called: providers send a test
 * delivery the moment a hook is created, which must already verify; and a retry after a crash reuses
 * the same id and secret, so any hook the crash orphaned still delivers validly signed requests.
 *
 * Single-flight: every provider call runs under a claim on the webhook record
 * ({@link RepositoryWebhookRepository.claimRegistration}), taken without waiting — a second worker
 * or sweep that finds it held leaves the repository to the holder. Before creating a hook the
 * provider is asked for hooks already delivering to this webhook's callback URL (which embeds its
 * stable id): one is adopted, any others are deleted as strays. That also covers a crash between the
 * provider creating a hook and this process recording it — the next attempt adopts the hook rather
 * than creating a second one (which GitHub would refuse with a 422).
 *
 * When `verifyIntervalMs` is set, an active hook is periodically looked up on the provider; one
 * deleted there is recorded as `hook_missing`, which makes a registration due at once.
 */
export class EnsureRepositoryWebhookUseCase {
  /**
   * @param webhookRepository - Reads and records the repository's webhook state and secret.
   * @param registrars - Chooses the provider's registrar.
   * @param settings - Whether webhooks are enabled on this server, and the failure retry interval.
   * @param generateSecret - Generates a new shared secret; random by default.
   * @param generateId - Generates a new webhook id; a random UUID by default.
   */
  constructor(
    private readonly webhookRepository: RepositoryWebhookRepository,
    private readonly registrars: RepositoryWebhookRegistrarRegistry,
    private readonly settings: RepositoryWebhookSettings,
    private readonly generateSecret: () => string = () => randomBytes(SECRET_BYTES).toString('hex'),
    private readonly generateId: () => RepositoryWebhookId = () => RepositoryWebhookId.create(randomUUID()),
  ) {}

  /**
   * @param input - The repository, its credential source and the current time.
   * @returns The repository's webhook as it now stands. Never a failure: every reason a webhook could
   *   not be registered is recorded on the webhook itself.
   * @throws {RepositoryNotConnectedError} When the repository is disconnected, or its project
   *   deleted, while this runs.
   */
  async execute(input: EnsureRepositoryWebhookInput): Promise<Result<RepositoryWebhook, DomainError>> {
    const { repository, now } = input;
    const existing = await this.webhookRepository.findByProjectId(repository.projectId);

    if (this.settings.callbackUrlFor === null) {
      if (existing !== null && (existing.status === 'ACTIVE' || existing.failureReason === 'webhooks_disabled')) {
        return { success: true, value: existing };
      }
      const disabled = this.pendingFor(repository, existing).failed('webhooks_disabled', now);
      if (existing !== null) return this.record(disabled);
      // The first record is created through the claim: a sweep and the connection itself may both get
      // here at once, and the one that loses leaves the record to the other instead of failing.
      const claimToken = await this.claim(disabled, now);
      if (claimToken !== null) await this.webhookRepository.releaseRegistration(disabled.id, claimToken);
      return { success: true, value: disabled };
    }

    if (existing?.status === 'ACTIVE') return this.verifyIfDue(existing, input);

    // A webhook disabled server-wide is retried as soon as the server can receive deliveries.
    const enabledSinceLastAttempt = existing?.failureReason === 'webhooks_disabled';
    if (existing !== null && !enabledSinceLastAttempt && !existing.isRegistrationDue(now, this.settings.retryIntervalMs)) {
      return { success: true, value: existing };
    }

    const pending = this.pendingFor(repository, existing);
    const claimToken = await this.claim(existing ?? pending, now);
    if (claimToken === null) return { success: true, value: existing ?? pending };
    try {
      return await this.registerClaimed(pending, existing, input, this.settings.callbackUrlFor(repository.provider, pending.id));
    } finally {
      await this.webhookRepository.releaseRegistration(pending.id, claimToken);
    }
  }

  private async registerClaimed(
    pending: RepositoryWebhook,
    existing: RepositoryWebhook | null,
    input: EnsureRepositoryWebhookInput,
    callbackUrl: string,
  ): Promise<Result<RepositoryWebhook, DomainError>> {
    const { repository, now } = input;
    const registrar = this.registrars.forProvider(repository.provider);
    if (registrar === undefined) return this.record(pending.failed('unsupported_remote', now));

    const credential = await input.loadCredential();
    if (credential === null) return this.record(pending.failed('credential_missing', now));

    const secret = (existing === null ? null : await this.webhookRepository.loadSecret(existing.id)) ?? this.generateSecret();
    await this.webhookRepository.save(pending, secret);

    const found = await this.call(() => registrar.findHooks({ remoteUrl: repository.remoteUrl, callbackUrl, credential }));
    if (!found.ok) return this.record(pending.failed(found.reason, now, found.detail ?? null));
    const [adopted, ...strays] = found.providerHookIds;
    if (adopted !== undefined) {
      // A hook delivering to this webhook's own URL was created by an earlier attempt with this same
      // secret (the id and secret are saved before every provider call), so it is adopted as is.
      for (const stray of strays) {
        await this.call(() => registrar.deregister({ remoteUrl: repository.remoteUrl, providerHookId: stray, credential }));
      }
      return this.record(pending.activated(adopted, now));
    }

    const outcome = await this.call(() => registrar.register({ remoteUrl: repository.remoteUrl, callbackUrl, secret, credential }));
    return this.record(
      outcome.ok ? pending.activated(outcome.providerHookId, now) : pending.failed(outcome.reason, now, outcome.detail ?? null),
    );
  }

  /** Looks an active hook up on the provider once its verification is due. */
  private async verifyIfDue(
    active: RepositoryWebhook,
    input: EnsureRepositoryWebhookInput,
  ): Promise<Result<RepositoryWebhook, DomainError>> {
    const { repository, now } = input;
    const interval = this.settings.verifyIntervalMs;
    if (interval === undefined || interval === null || !active.isVerificationDue(now, interval)) {
      return { success: true, value: active };
    }
    const registrar = this.registrars.forProvider(repository.provider);
    if (registrar === undefined || active.providerHookId === null) return { success: true, value: active };

    const claimToken = await this.claim(active, now);
    if (claimToken === null) return { success: true, value: active };
    try {
      const credential = await input.loadCredential();
      if (credential === null) return this.record(active.verified(now));
      const providerHookId = active.providerHookId;
      const outcome = await this.call(() => registrar.verify({ remoteUrl: repository.remoteUrl, providerHookId, credential }));
      // A provider that cannot be asked right now is asked again after a full interval, not every sweep.
      if (!outcome.ok || outcome.exists) return this.record(active.verified(now));
      return this.record(active.failed('hook_missing', now));
    } finally {
      await this.webhookRepository.releaseRegistration(active.id, claimToken);
    }
  }

  private claim(webhook: RepositoryWebhook, now: Date): Promise<string | null> {
    const leaseMs = this.settings.registrationLeaseMs ?? DEFAULT_REGISTRATION_LEASE_MS;
    return this.webhookRepository.claimRegistration(webhook, new Date(now.getTime() + leaseMs), now);
  }

  private pendingFor(repository: GitRepository, existing: RepositoryWebhook | null): RepositoryWebhook {
    return RepositoryWebhook.pending(
      existing?.id ?? this.generateId(),
      repository.projectId,
      repository.id,
      repository.provider,
    );
  }

  private async call<Outcome>(
    providerCall: () => Promise<Outcome>,
  ): Promise<Outcome | WebhookProviderFailure> {
    try {
      return await providerCall();
    } catch {
      // A registrar reports provider failures as outcomes; anything thrown is an unexpected
      // transport failure, which for the user means the same thing: the provider was not reached.
      return { ok: false, reason: 'provider_unreachable' };
    }
  }

  private async record(webhook: RepositoryWebhook): Promise<Result<RepositoryWebhook, DomainError>> {
    await this.webhookRepository.save(webhook);
    return { success: true, value: webhook };
  }
}

