import type {
  PendingWebhookDeregistration,
  PendingWebhookDeregistrationRepository,
} from '../../../src/ports/git/pending-webhook-deregistration-repository';
import type { WebhookProviderCredential } from '../../../src/ports/git/repository-webhook-registrar';
import type { ProjectId } from '../../../src/value-objects/ids/project-id';

/** In-memory PendingWebhookDeregistrationRepository: records seeded or captured, with a due time each. */
export class InMemoryPendingWebhookDeregistrationRepository implements PendingWebhookDeregistrationRepository {
  private readonly records = new Map<string, { record: PendingWebhookDeregistration; dueAt: Date; credential: WebhookProviderCredential }>();
  /** Every project a deletion asked to record, in order, and when. */
  readonly recordedProjects: { projectId: string; at: Date }[] = [];
  /** Makes {@link recordForProject} throw, as a database outage would. */
  failRecording = false;

  /**
   * @param record - A pending deregistration to hold.
   * @param credential - The credential to hand back for it.
   * @param dueAt - When its next attempt is due.
   */
  seed(record: PendingWebhookDeregistration, credential: WebhookProviderCredential, dueAt: Date): void {
    this.records.set(record.id, { record, credential, dueAt });
  }

  /** @returns The held records, keyed by id, with their due times. */
  held(): { record: PendingWebhookDeregistration; dueAt: Date }[] {
    return [...this.records.values()].map(({ record, dueAt }) => ({ record, dueAt }));
  }

  async recordForProject(projectId: ProjectId, now: Date): Promise<boolean> {
    if (this.failRecording) throw new Error('database unavailable');
    this.recordedProjects.push({ projectId: projectId.value, at: now });
    return true;
  }

  async findDue(now: Date, limit: number): Promise<PendingWebhookDeregistration[]> {
    return [...this.records.values()]
      .filter(({ dueAt }) => dueAt.getTime() <= now.getTime())
      .slice(0, limit)
      .map(({ record }) => record);
  }

  async loadCredential(id: string): Promise<WebhookProviderCredential | null> {
    return this.records.get(id)?.credential ?? null;
  }

  async remove(id: string): Promise<void> {
    this.records.delete(id);
  }

  async postpone(id: string, nextAttemptAt: Date): Promise<void> {
    const held = this.records.get(id);
    if (held === undefined) return;
    this.records.set(id, { ...held, record: { ...held.record, attempts: held.record.attempts + 1 }, dueAt: nextAttemptAt });
  }
}
