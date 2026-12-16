import { randomBytes, randomUUID } from 'node:crypto';
import { GitRepository } from '../../entities/git-repository';
import { RepositoryWebhook } from '../../entities/repository-webhook';
import { RepositoryWebhookId } from '../../value-objects/ids/repository-webhook-id';
import { GitProvider } from '../../value-objects/project/git-provider';
import { RepositoryWebhookRepository } from '../../ports/git/repository-webhook-repository';
import {
  RepositoryWebhookRegistrar,
  RepositoryWebhookRegistrarRegistry,
  WebhookProviderCredential,
  WebhookRegistrationOutcome,
  WebhookRegistrationRequest,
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
}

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
   */
  async execute(input: EnsureRepositoryWebhookInput): Promise<Result<RepositoryWebhook, DomainError>> {
    const { repository, now } = input;
    const existing = await this.webhookRepository.findByProjectId(repository.projectId);

    if (this.settings.callbackUrlFor === null) {
      if (existing !== null && (existing.status === 'ACTIVE' || existing.failureReason === 'webhooks_disabled')) {
        return { success: true, value: existing };
      }
      const disabled = this.pendingFor(repository, existing).failed('webhooks_disabled', now);
      await this.webhookRepository.save(disabled);
      return { success: true, value: disabled };
    }

    // A webhook disabled server-wide is retried as soon as the server can receive deliveries.
    const enabledSinceLastAttempt = existing?.failureReason === 'webhooks_disabled';
    if (existing !== null && !enabledSinceLastAttempt && !existing.isRegistrationDue(now, this.settings.retryIntervalMs)) {
      return { success: true, value: existing };
    }

    const pending = this.pendingFor(repository, existing);
    const registrar = this.registrars.forProvider(repository.provider);
    if (registrar === undefined) return this.record(pending.failed('unsupported_remote', now));

    const credential = await input.loadCredential();
    if (credential === null) return this.record(pending.failed('credential_missing', now));

    const secret = (existing === null ? null : await this.webhookRepository.loadSecret(existing.id)) ?? this.generateSecret();
    await this.webhookRepository.save(pending, secret);

    const outcome = await this.register(registrar, {
      remoteUrl: repository.remoteUrl,
      callbackUrl: this.settings.callbackUrlFor(repository.provider, pending.id),
      secret,
      credential,
    });
    return this.record(outcome.ok ? pending.activated(outcome.providerHookId, now) : pending.failed(outcome.reason, now));
  }

  private pendingFor(repository: GitRepository, existing: RepositoryWebhook | null): RepositoryWebhook {
    return RepositoryWebhook.pending(
      existing?.id ?? this.generateId(),
      repository.projectId,
      repository.id,
      repository.provider,
    );
  }

  private async register(
    registrar: RepositoryWebhookRegistrar,
    request: WebhookRegistrationRequest,
  ): Promise<WebhookRegistrationOutcome> {
    try {
      return await registrar.register(request);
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

