import {
  GitProvider,
  GitRepositoryId,
  ProjectId,
  RepositoryNotConnectedError,
  RepositoryWebhook,
  RepositoryWebhookId,
} from '@asciidocollab/domain';
import { Prisma } from '@prisma/client';
import {
  PrismaRepositoryWebhookRepository,
  type RepositoryWebhookRow,
  type RepositoryWebhookRowCreate,
  type RepositoryWebhookRowStore,
  type RepositoryWebhookRowUpsert,
  type RepositoryWebhookRowUpdate,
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

  async create(command: RepositoryWebhookRowCreate): Promise<unknown> {
    const clash = [...this.rows.values()].some(
      (row) => row.id === command.data.id || row.projectId === command.data.projectId || row.gitRepositoryId === command.data.gitRepositoryId,
    );
    if (clash) throw new Prisma.PrismaClientKnownRequestError('Unique constraint failed', { code: 'P2002', clientVersion: 'test' });
    const row: RepositoryWebhookRow = {
      lastDeliveryAt: null,
      refreshRequestedAt: null,
      encryptedSecret: null,
      ...command.data,
    };
    this.rows.set(command.data.id, row);
    return row;
  }

  async updateMany(command: RepositoryWebhookRowUpdate): Promise<{ count: number }> {
    const where = command.where;
    const existing = this.rows.get(where.id);
    if (existing === undefined) return { count: 0 };
    if ('claimToken' in where && existing.claimToken !== where.claimToken) return { count: 0 };
    if ('status' in where && existing.status !== where.status) return { count: 0 };
    if ('OR' in where) {
      const free = existing.claimExpiresAt === null || existing.claimExpiresAt === undefined;
      const lapsed = !free && existing.claimExpiresAt !== null && existing.claimExpiresAt !== undefined
        && existing.claimExpiresAt.getTime() < where.OR[1].claimExpiresAt.lt.getTime();
      if (!free && !lapsed) return { count: 0 };
    }
    this.rows.set(where.id, { ...existing, ...command.data });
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

  it('records a missed delivery on an active webhook only, without a registration save reverting it', async () => {
    const { repository } = build();
    await repository.save(pending, 's');
    await repository.recordMissedDelivery(WEBHOOK_ID, AT);
    const read1 = await repository.findById(WEBHOOK_ID);
    expect(read1?.missedDeliveryAt).toBeNull();

    const active = pending.activated('1', AT);
    await repository.save(active);
    const seenAt = new Date(AT.getTime() + 1000);
    await repository.recordMissedDelivery(WEBHOOK_ID, seenAt);
    await repository.save(active.verified(new Date(seenAt.getTime() + 1)));

    const read2 = await repository.findById(WEBHOOK_ID);
    expect(read2?.missedDeliveryAt).toEqual(seenAt);
  });

  it("round-trips the provider's explanation of a failed registration", async () => {
    const { repository } = build();
    await repository.save(pending.failed('provider_rejected', AT, 'Not an allowed webhook destination'), 's');
    const read3 = await repository.findById(WEBHOOK_ID);
    expect(read3?.failureDetail).toBe('Not an allowed webhook destination');
  });

  it('drops a stored explanation from a row that is not a failed registration', async () => {
    const { repository, rows } = build();
    await repository.save(pending.activated('1', AT), 's');
    const row = rows.rows.get(WEBHOOK_ID.value);
    if (row === undefined) throw new Error('row missing');
    rows.rows.set(WEBHOOK_ID.value, { ...row, failureDetail: 'left behind' });
    const read4 = await repository.findById(WEBHOOK_ID);
    expect(read4?.failureDetail).toBeNull();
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

  it('round-trips when an active hook was last confirmed to exist', async () => {
    const { repository } = build();
    const checkedAt = new Date(AT.getTime() + 60_000);
    await repository.save(pending.activated('17', AT).verified(checkedAt), 's');

    const found = await repository.findById(WEBHOOK_ID);
    expect(found?.lastVerifiedAt).toEqual(checkedAt);
  });

  it('reports a repository link deleted meanwhile instead of letting the foreign-key error escape', async () => {
    const { repository, rows } = build();
    const gone = new Prisma.PrismaClientKnownRequestError('Foreign key constraint violated', { code: 'P2003', clientVersion: 'test' });
    jest.spyOn(rows, 'upsert').mockRejectedValue(gone);
    jest.spyOn(rows, 'create').mockRejectedValue(gone);

    await expect(repository.save(pending)).rejects.toBeInstanceOf(RepositoryNotConnectedError);
    await expect(repository.claimRegistration(pending, AT, AT)).rejects.toBeInstanceOf(RepositoryNotConnectedError);
  });

  it('lets any other database failure through', async () => {
    const { repository, rows } = build();
    const unreachable = new Prisma.PrismaClientKnownRequestError('Cannot reach database', { code: 'P1001', clientVersion: 'test' });
    jest.spyOn(rows, 'upsert').mockRejectedValue(unreachable);
    jest.spyOn(rows, 'create').mockRejectedValue(unreachable);

    await expect(repository.save(pending)).rejects.toBe(unreachable);
    await expect(repository.claimRegistration(pending, AT, AT)).rejects.toBe(unreachable);
  });

  describe('registration claims', () => {
    const until = new Date(AT.getTime() + 300_000);

    it('creates the record with the claim when the project has none yet', async () => {
      const { repository, rows } = build();

      const token = await repository.claimRegistration(pending, until, AT);

      expect(token).not.toBeNull();
      expect(rows.rows.get(WEBHOOK_ID.value)).toMatchObject({ status: 'PENDING', claimToken: token, claimExpiresAt: until });
    });

    it('refuses a second claim while the first is held, and when another process created the record first', async () => {
      const { repository } = build();
      expect(await repository.claimRegistration(pending, until, AT)).not.toBeNull();

      expect(await repository.claimRegistration(pending, until, AT)).toBeNull();
      const otherId = RepositoryWebhookId.create('550e8400-e29b-41d4-a716-446655440011');
      const racing = RepositoryWebhook.pending(otherId, PROJECT_ID, REPOSITORY_ID, GitProvider.create('bitbucket-datacenter'));
      expect(await repository.claimRegistration(racing, until, AT)).toBeNull();
    });

    it('lets a claim be taken again once released, or once it lapsed', async () => {
      const { repository } = build();
      const first = await repository.claimRegistration(pending, until, AT);
      if (first === null) throw new Error('first claim refused');
      await repository.releaseRegistration(WEBHOOK_ID, first);
      const second = await repository.claimRegistration(pending, until, AT);
      expect(second).not.toBeNull();

      expect(await repository.claimRegistration(pending, until, new Date(until.getTime() + 1))).not.toBeNull();
    });

    it('never releases a claim another holder took over after this one lapsed', async () => {
      const { repository } = build();
      const stale = await repository.claimRegistration(pending, until, AT);
      if (stale === null) throw new Error('first claim refused');
      const successor = await repository.claimRegistration(pending, new Date(until.getTime() + 300_000), new Date(until.getTime() + 1));
      expect(successor).not.toBeNull();

      await repository.releaseRegistration(WEBHOOK_ID, stale);

      expect(await repository.claimRegistration(pending, until, new Date(until.getTime() + 2))).toBeNull();
    });

    it('keeps a held claim through a registration save', async () => {
      const { repository } = build();
      await repository.claimRegistration(pending, until, AT);
      await repository.save(pending.activated('3', AT), 'secret');

      expect(await repository.claimRegistration(pending, until, AT)).toBeNull();
    });
  });
});
