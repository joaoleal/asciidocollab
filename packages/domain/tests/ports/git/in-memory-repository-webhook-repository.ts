import { RepositoryWebhook } from '../../../src/entities/repository-webhook';
import { RepositoryWebhookId } from '../../../src/value-objects/ids/repository-webhook-id';
import { ProjectId } from '../../../src/value-objects/ids/project-id';
import { RepositoryWebhookRepository } from '../../../src/ports/git/repository-webhook-repository';

/** In-memory RepositoryWebhookRepository: records keyed by webhook id, secrets kept alongside. */
export class InMemoryRepositoryWebhookRepository implements RepositoryWebhookRepository {
  private readonly storage = new Map<string, RepositoryWebhook>();
  private readonly secrets = new Map<string, string>();

  async findById(id: RepositoryWebhookId): Promise<RepositoryWebhook | null> {
    return this.storage.get(id.value) ?? null;
  }

  async findByProjectId(projectId: ProjectId): Promise<RepositoryWebhook | null> {
    return [...this.storage.values()].find((webhook) => webhook.projectId.equals(projectId)) ?? null;
  }

  async save(webhook: RepositoryWebhook, secret?: string): Promise<void> {
    // One webhook per project, as the unique key on the real table enforces.
    for (const [key, existing] of this.storage) {
      if (existing.projectId.equals(webhook.projectId) && key !== webhook.id.value) {
        this.storage.delete(key);
        this.secrets.delete(key);
      }
    }
    this.storage.set(webhook.id.value, webhook);
    if (secret !== undefined) this.secrets.set(webhook.id.value, secret);
  }

  async loadSecret(id: RepositoryWebhookId): Promise<string | null> {
    return this.secrets.get(id.value) ?? null;
  }

  async recordDelivery(id: RepositoryWebhookId, receivedAt: Date, refreshRequested: boolean): Promise<void> {
    const existing = this.storage.get(id.value);
    if (existing === undefined) return;
    this.storage.set(id.value, existing.withDelivery(receivedAt, refreshRequested));
  }

  async deleteByProjectId(projectId: ProjectId): Promise<void> {
    for (const [key, existing] of this.storage) {
      if (existing.projectId.equals(projectId)) {
        this.storage.delete(key);
        this.secrets.delete(key);
      }
    }
  }
}
