import type { ProjectId, RepositoryWebhook, RepositoryWebhookId, RepositoryWebhookRepository } from '@asciidocollab/domain';

/**
 * A local, minimal in-memory `RepositoryWebhookRepository` fake for this app's tests (this app keeps
 * its own fakes rather than reusing `packages/domain/tests'`, as the sibling helpers explain).
 */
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
    this.storage.set(webhook.id.value, webhook);
    if (secret !== undefined) this.secrets.set(webhook.id.value, secret);
  }

  async loadSecret(id: RepositoryWebhookId): Promise<string | null> {
    return this.secrets.get(id.value) ?? null;
  }

  async recordDelivery(id: RepositoryWebhookId, receivedAt: Date, refreshRequested: boolean): Promise<void> {
    const existing = this.storage.get(id.value);
    if (existing !== undefined) this.storage.set(id.value, existing.withDelivery(receivedAt, refreshRequested));
  }

  async deleteByProjectId(projectId: ProjectId): Promise<void> {
    for (const [key, webhook] of this.storage) {
      if (webhook.projectId.equals(projectId)) {
        this.storage.delete(key);
        this.secrets.delete(key);
      }
    }
  }
}
