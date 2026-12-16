import {
  GitProvider,
  GitRepositoryId,
  ProjectId,
  RepositoryWebhook,
  RepositoryWebhookId,
} from '@asciidocollab/domain';
import {
  PrismaRepositoryWebhookRepository,
  type RepositoryWebhookRow,
  type RepositoryWebhookRowStore,
  type RepositoryWebhookRowUpsert,
  type RepositoryWebhookDeliveryUpdate,
} from '../../../src/persistence/git/prisma-repository-webhook.repository';
import { SessionEncryption } from '../../../src/services/session-encryption';

// 32 zero bytes in base64 — a fixed test-only key so the test can decrypt what was stored.
const KEY = 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=';
const WEBHOOK_ID = RepositoryWebhookId.create('550e8400-e29b-41d4-a716-446655440010');
const PROJECT_ID = ProjectId.create('550e8400-e29b-41d4-a716-446655440000');
const REPOSITORY_ID = GitRepositoryId.create('550e8400-e29b-41d4-a716-446655440099');
const AT = new Date('2026-12-01T10:00:00Z');

/** A plain in-memory stand-in for the `gitRepositoryWebhook` delegate, keyed by id. */
class FakeRowStore implements RepositoryWebhookRowStore {
  readonly rows = new Map<string, RepositoryWebhookRow>();

  async findUnique(query: { where: { id: string } | { projectId: string } }): Promise<RepositoryWebhookRow | null> {
    const where = query.where;
    return [...this.rows.values()].find((row) => ('id' in where ? row.id === where.id : row.projectId === where.projectId)) ?? null;
  }

  async upsert(command: RepositoryWebhookRowUpsert): Promise<unknown> {
    const existing = this.rows.get(command.where.id);
    const next: RepositoryWebhookRow = existing
      ? { ...existing, ...command.update }
      : {
          lastDeliveryAt: null,
          refreshRequestedAt: null,
          encryptedSecret: null,
          ...command.create,
        };
    this.rows.set(command.where.id, next);
    return next;
  }

  async updateMany(command: RepositoryWebhookDeliveryUpdate): Promise<{ count: number }> {
    const existing = this.rows.get(command.where.id);
    if (existing === undefined) return { count: 0 };
    this.rows.set(command.where.id, { ...existing, ...command.data });
    return { count: 1 };
  }

  async deleteMany(command: { where: { projectId: string } }): Promise<{ count: number }> {
    let count = 0;
    for (const [id, row] of this.rows) {
      if (row.projectId === command.where.projectId) {
        this.rows.delete(id);
        count += 1;
      }
    }
    return { count };
  }
}

function build() {
  const rows = new FakeRowStore();
  const encryption = new SessionEncryption({ encryptionKey: KEY });
  return { rows, encryption, repository: new PrismaRepositoryWebhookRepository(rows, encryption) };
}

const pending = RepositoryWebhook.pending(WEBHOOK_ID, PROJECT_ID, REPOSITORY_ID, GitProvider.create('bitbucket-datacenter'));

describe('PrismaRepositoryWebhookRepository', () => {
  it('round-trips the registration state by id and by project', async () => {
    const { repository } = build();
    await repository.save(pending.activated('17', AT), 'secret');

    for (const found of [await repository.findById(WEBHOOK_ID), await repository.findByProjectId(PROJECT_ID)]) {
      expect(found?.status).toBe('ACTIVE');
      expect(found?.providerHookId).toBe('17');
      expect(found?.provider.value).toBe('bitbucket-datacenter');
      expect(found?.lastAttemptAt).toEqual(AT);
    }
  });

  it('stores the secret encrypted and decrypts it only through loadSecret', async () => {
    const { repository, rows, encryption } = build();
    await repository.save(pending, 'plain-secret');

    const stored = rows.rows.get(WEBHOOK_ID.value)?.encryptedSecret;
    expect(stored).not.toBe('plain-secret');
    expect(stored && encryption.decrypt(stored)).toBe('plain-secret');
    expect(await repository.loadSecret(WEBHOOK_ID)).toBe('plain-secret');
  });

  it('keeps the stored secret when a later save omits it', async () => {
    const { repository } = build();
    await repository.save(pending, 'kept');
    await repository.save(pending.failed('provider_unreachable', AT));
    expect(await repository.loadSecret(WEBHOOK_ID)).toBe('kept');
  });

  it('reports no secret for an unknown webhook or one saved without a secret', async () => {
    const { repository } = build();
    expect(await repository.loadSecret(WEBHOOK_ID)).toBeNull();
    await repository.save(pending.failed('webhooks_disabled', AT));
    expect(await repository.loadSecret(WEBHOOK_ID)).toBeNull();
  });

  it('records deliveries without a registration save reverting them', async () => {
    const { repository } = build();
    await repository.save(pending, 's');
    await repository.recordDelivery(WEBHOOK_ID, AT, true);
    const later = new Date(AT.getTime() + 1000);
    await repository.recordDelivery(WEBHOOK_ID, later, false);
    await repository.save(pending.activated('1', later));

    const found = await repository.findById(WEBHOOK_ID);
    expect(found?.lastDeliveryAt).toEqual(later);
    expect(found?.refreshRequestedAt).toEqual(AT);
  });

  it('reads an unrecognized stored failure reason back as a provider rejection', async () => {
    const { repository, rows } = build();
    await repository.save(pending.failed('provider_unreachable', AT));
    const row = rows.rows.get(WEBHOOK_ID.value);
    if (row) rows.rows.set(WEBHOOK_ID.value, { ...row, failureReason: 'reason_from_the_future' });
    const found = await repository.findById(WEBHOOK_ID);
    expect(found?.failureReason).toBe('provider_rejected');
  });

  it('deletes a project webhook record', async () => {
    const { repository } = build();
    await repository.save(pending, 's');
    await repository.deleteByProjectId(PROJECT_ID);
    expect(await repository.findByProjectId(PROJECT_ID)).toBeNull();
  });
});
