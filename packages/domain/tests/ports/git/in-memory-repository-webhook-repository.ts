import { RepositoryWebhook } from '../../../src/entities/repository-webhook';
import { RepositoryWebhookId } from '../../../src/value-objects/ids/repository-webhook-id';
import { ProjectId } from '../../../src/value-objects/ids/project-id';
import { RepositoryWebhookRepository } from '../../../src/ports/git/repository-webhook-repository';

/** In-memory RepositoryWebhookRepository: records keyed by webhook id, secrets kept alongside. */
export class InMemoryRepositoryWebhookRepository implements RepositoryWebhookRepository {
  private readonly storage = new Map<string, RepositoryWebhook>();
  private readonly secrets = new Map<string, string>();
  private readonly claims = new Map<string, { token: string; until: Date }>();
  private claimCount = 0;
  /** Every claim taken, in order — lets a test see that a provider call ran under one. */
  readonly claimsTaken: string[] = [];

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

  async recordMissedDelivery(id: RepositoryWebhookId, seenAt: Date): Promise<void> {
    const existing = this.storage.get(id.value);
    if (existing === undefined) return;
    this.storage.set(id.value, existing.withMissedDelivery(seenAt));
  }

  async claimRegistration(webhook: RepositoryWebhook, until: Date, now: Date): Promise<string | null> {
    const existing = await this.findByProjectId(webhook.projectId);
    if (existing === null) {
      this.storage.set(webhook.id.value, webhook);
    } else {
      const held = this.claims.get(existing.id.value);
      if (held !== undefined && held.until.getTime() > now.getTime()) return null;
    }
    this.claimCount += 1;
    const token = `claim-${this.claimCount}`;
    this.claims.set((existing ?? webhook).id.value, { token, until });
    this.claimsTaken.push(token);
    return token;
  }

  async releaseRegistration(id: RepositoryWebhookId, claimToken: string): Promise<void> {
    if (this.claims.get(id.value)?.token === claimToken) this.claims.delete(id.value);
  }

  /**
   * @param id - The webhook to inspect.
   * @returns Whether a claim is currently held on it (expired or not).
   */
  isClaimed(id: RepositoryWebhookId): boolean {
    return this.claims.has(id.value);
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
