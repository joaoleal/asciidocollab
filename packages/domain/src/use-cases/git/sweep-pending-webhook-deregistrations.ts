import { GitProvider } from '../../value-objects/project/git-provider';
import { RepositoryWebhookId } from '../../value-objects/ids/repository-webhook-id';
import type { ProjectRepository } from '../../ports/project/project.repository';
import type {
  PendingWebhookDeregistration,
  PendingWebhookDeregistrationRepository,
} from '../../ports/git/pending-webhook-deregistration-repository';
import type {
  RepositoryWebhookRegistrar,
  RepositoryWebhookRegistrarRegistry,
  WebhookProviderCredential,
} from '../../ports/git/repository-webhook-registrar';
import { DomainError } from '../../errors/domain-error';
import { Result } from '../../types/result';

/** Settings {@link SweepPendingWebhookDeregistrationsUseCase} applies. */
export interface PendingWebhookDeregistrationSettings {
  /**
   * Builds a webhook's delivery URL (to find hooks whose id was never recorded), or null when this
   * server has no public base URL — then only recorded hook ids are deleted.
   */
  readonly callbackUrlFor: ((provider: GitProvider, id: RepositoryWebhookId) => string) | null;
  /** The wait after a first failed attempt; each further failure doubles it. */
  readonly retryIntervalMs: number;
  /** The longest wait between two attempts. */
  readonly maxRetryIntervalMs: number;
  /** How many attempts are made before the hook is given up on. */
  readonly maxAttempts: number;
  /** The most records worked off per sweep. */
  readonly batchSize: number;
}

/** What one sweep did. */
export interface PendingWebhookDeregistrationSweep {
  /** Records whose hooks were deleted (or were found already gone). */
  readonly deleted: number;
  /** Records whose attempt failed and will be retried. */
  readonly postponed: number;
  /** Records dropped: their project still exists, or their attempts ran out. */
  readonly dropped: number;
}

/**
 * Deletes the provider hooks deleted projects left behind. Runs in the git worker, the one process
 * allowed to call a provider, on every background sweep; each record is the one
 * `PendingWebhookDeregistrationRepository.recordForProject` copied before its project was deleted.
 *
 * For each due record: if the project still exists (its deletion failed after the record was
 * written) the record is dropped and nothing is deleted — the hook is still in use. Otherwise the
 * provider's hooks delivering to the webhook's URL are listed and each deleted, together with the
 * recorded hook id; a failure is retried with a doubling back-off up to `maxAttempts`, after which
 * the record is dropped. An orphaned hook only ever delivers to a webhook id this server no longer
 * knows, which is refused, so giving up leaves noise on the provider, never access.
 */
export class SweepPendingWebhookDeregistrationsUseCase {
  /**
   * @param pending - Reads, postpones and forgets pending deregistrations.
   * @param projects - Confirms a record's project is really gone.
   * @param registrars - Chooses the provider's registrar.
   * @param settings - Callback URL builder, back-off and batch size.
   */
  constructor(
    private readonly pending: PendingWebhookDeregistrationRepository,
    private readonly projects: Pick<ProjectRepository, 'findById'>,
    private readonly registrars: RepositoryWebhookRegistrarRegistry,
    private readonly settings: PendingWebhookDeregistrationSettings,
  ) {}

  /**
   * @param now - The current time.
   * @returns What the sweep did. Never a failure: every per-record failure is recorded on the record.
   */
  async execute(now: Date): Promise<Result<PendingWebhookDeregistrationSweep, DomainError>> {
    let deleted = 0;
    let postponed = 0;
    let dropped = 0;
    for (const record of await this.pending.findDue(now, this.settings.batchSize)) {
      const outcome = await this.work(record, now);
      if (outcome === 'deleted') deleted += 1;
      else if (outcome === 'postponed') postponed += 1;
      else dropped += 1;
    }
    return { success: true, value: { deleted, postponed, dropped } };
  }

  private async work(record: PendingWebhookDeregistration, now: Date): Promise<'deleted' | 'postponed' | 'dropped'> {
    const registrar = this.registrars.forProvider(record.provider);
    const credential = await this.pending.loadCredential(record.id);
    if ((await this.projects.findById(record.projectId)) !== null || registrar === undefined || credential === null) {
      await this.pending.remove(record.id);
      return 'dropped';
    }

    if (await this.deleteHooks(record, registrar, credential)) {
      await this.pending.remove(record.id);
      return 'deleted';
    }
    const attempts = record.attempts + 1;
    if (attempts >= this.settings.maxAttempts) {
      await this.pending.remove(record.id);
      return 'dropped';
    }
    const delay = Math.min(this.settings.retryIntervalMs * 2 ** (attempts - 1), this.settings.maxRetryIntervalMs);
    await this.pending.postpone(record.id, new Date(now.getTime() + delay));
    return 'postponed';
  }

  /** Deletes every hook of the record; true only when the provider confirmed each deletion. */
  private async deleteHooks(
    record: PendingWebhookDeregistration,
    registrar: RepositoryWebhookRegistrar,
    credential: WebhookProviderCredential,
  ): Promise<boolean> {
    try {
      const hookIds = new Set<string>(record.providerHookId === null ? [] : [record.providerHookId]);
      const callbackUrl = this.settings.callbackUrlFor?.(record.provider, record.webhookId) ?? null;
      if (callbackUrl !== null) {
        const found = await registrar.findHooks({ remoteUrl: record.remoteUrl, callbackUrl, credential });
        if (!found.ok) return false;
        for (const hookId of found.providerHookIds) hookIds.add(hookId);
      }
      let allDeleted = true;
      for (const providerHookId of hookIds) {
        const outcome = await registrar.deregister({ remoteUrl: record.remoteUrl, providerHookId, credential });
        allDeleted &&= outcome.ok;
      }
      return allDeleted;
    } catch {
      return false;
    }
  }
}
