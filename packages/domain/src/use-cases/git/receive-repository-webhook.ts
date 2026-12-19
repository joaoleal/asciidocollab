import { RepositoryWebhookId } from '../../value-objects/ids/repository-webhook-id';
import { GitProvider } from '../../value-objects/project/git-provider';
import { findGitProviderStrategy } from '../../value-objects/project/git-provider-strategies';
import { RepositoryWebhookRepository } from '../../ports/git/repository-webhook-repository';
import { GitRepositoryRepository } from '../../ports/project/git-repository.repository';
import { WebhookDelivery, WebhookEvent, WebhookProviderAdapterRegistry } from '../../ports/git/webhook-delivery';
import { WebhookDeliveryRejectedError } from '../../errors/git/webhook-delivery-rejected';
import { DomainError } from '../../errors/domain-error';
import { RepositoryWebhook } from '../../entities/repository-webhook';
import { Result } from '../../types/result';

/** Input for {@link ReceiveRepositoryWebhookUseCase.execute}. */
export interface ReceiveRepositoryWebhookInput {
  /** The provider name the delivery URL carried. Untrusted. */
  readonly provider: string;
  /** The webhook id the delivery URL carried. Untrusted. */
  readonly webhookId: string;
  /** The inbound request — headers and the exact body bytes. */
  readonly delivery: WebhookDelivery;
  /** When the delivery arrived. Defaults to now. */
  readonly receivedAt?: Date;
}

/**
 * What a verified delivery led to:
 * - `refresh_requested` — a push the repository's state depends on; a background fetch is now due;
 * - `ignored` — a push to another ref, an event this server does not act on, or a repository that is
 *   gone;
 * - `acknowledged` — the provider testing the hook.
 */
export interface ReceiveRepositoryWebhookResult {
  /** What the delivery led to. */
  readonly outcome: 'refresh_requested' | 'ignored' | 'acknowledged';
}

/** The one refusal every unaccepted delivery gets. */
function rejection(): Result<ReceiveRepositoryWebhookResult, DomainError> {
  return { success: false, error: new WebhookDeliveryRejectedError() };
}

/**
 * Accepts one inbound webhook delivery: proves it came from the provider holding the webhook's
 * secret, reads what it reported, and — for a push to the branch the project tracks — records that a
 * refresh is owed. It never fetches itself: the background refresh scheduler sees the request on its
 * next sweep and enqueues one `FETCH`, so a burst of pushes costs the provider one fetch, and the
 * fetch is serialized against user git operations exactly as every other one is.
 *
 * Every refusal is the same {@link WebhookDeliveryRejectedError} — an unknown or malformed id, a
 * provider mismatch, a missing secret and a bad signature are indistinguishable to the caller, so the
 * endpoint cannot be used to discover which webhook ids exist.
 */
export class ReceiveRepositoryWebhookUseCase {
  /**
   * @param webhookRepository - Finds the webhook, reads its secret and records the delivery.
   * @param gitRepositoryRepository - Reads the branch the project tracks.
   * @param adapters - Chooses the provider's signature verifier and payload parser.
   */
  constructor(
    private readonly webhookRepository: RepositoryWebhookRepository,
    private readonly gitRepositoryRepository: GitRepositoryRepository,
    private readonly adapters: WebhookProviderAdapterRegistry,
  ) {}

  /**
   * @param input - The delivery and what its URL named.
   * @returns What the delivery led to, or a rejection that says nothing about why.
   */
  async execute(input: ReceiveRepositoryWebhookInput): Promise<Result<ReceiveRepositoryWebhookResult, DomainError>> {
    const webhook = await this.findWebhook(input.webhookId);
    if (webhook === null) return rejection();
    if (findGitProviderStrategy(input.provider) === undefined) return rejection();
    if (!webhook.provider.equals(GitProvider.create(input.provider))) return rejection();

    const adapter = this.adapters.forProvider(webhook.provider);
    if (adapter === undefined) return rejection();

    const secret = await this.webhookRepository.loadSecret(webhook.id);
    if (secret === null || secret.length === 0) return rejection();
    if (!adapter.verifier.verify(input.delivery, secret)) return rejection();

    const receivedAt = input.receivedAt ?? new Date();
    const outcome = await this.outcomeOf(webhook, adapter.parser.parse(input.delivery));
    await this.webhookRepository.recordDelivery(webhook.id, receivedAt, outcome === 'refresh_requested');
    return { success: true, value: { outcome } };
  }

  private async findWebhook(rawId: string): Promise<RepositoryWebhook | null> {
    let id: RepositoryWebhookId;
    try {
      id = RepositoryWebhookId.create(rawId);
    } catch {
      return null;
    }
    return this.webhookRepository.findById(id);
  }

  private async outcomeOf(
    webhook: RepositoryWebhook,
    event: WebhookEvent,
  ): Promise<ReceiveRepositoryWebhookResult['outcome']> {
    if (event.kind === 'ping') return 'acknowledged';
    if (event.kind === 'other') return 'ignored';

    const repository = await this.gitRepositoryRepository.findByProjectId(webhook.projectId);
    if (repository === null) return 'ignored';
    // Unknown refs: something was pushed, and a refs-only fetch is cheap — refresh rather than miss it.
    if (event.refs === null) return 'refresh_requested';
    const trackedReference = `refs/heads/${repository.currentBranch}`;
    return event.refs.includes(trackedReference) ? 'refresh_requested' : 'ignored';
  }
}
