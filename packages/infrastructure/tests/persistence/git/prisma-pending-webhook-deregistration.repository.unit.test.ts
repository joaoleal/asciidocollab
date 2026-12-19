import { ProjectId } from '@asciidocollab/domain';
import {
  PrismaPendingWebhookDeregistrationRepository,
  type PendingWebhookDeregistrationRow,
  type PendingWebhookDeregistrationRowCreate,
  type PendingWebhookDeregistrationStore,
} from '../../../src/persistence/git/prisma-pending-webhook-deregistration.repository';
import type { RepositoryWebhookRow } from '../../../src/persistence/git/prisma-repository-webhook.repository';
import { SessionEncryption } from '../../../src/services/session-encryption';

const KEY = 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=';
const PROJECT_ID = ProjectId.create('550e8400-e29b-41d4-a716-446655440000');
const WEBHOOK_ID = '550e8400-e29b-41d4-a716-446655440010';
const NOW = new Date('2026-12-01T10:00:00Z');
const REMOTE_URL = 'https://bitbucket.example.com/scm/DOCS/guide.git';

function webhookRow(changes: Partial<RepositoryWebhookRow> = {}): RepositoryWebhookRow {
  return {
    id: WEBHOOK_ID,
    gitRepositoryId: '550e8400-e29b-41d4-a716-446655440099',
    projectId: PROJECT_ID.value,
    provider: 'BITBUCKET_DATACENTER',
    status: 'ACTIVE',
    providerHookId: '17',
    failureReason: null,
    encryptedSecret: null,
    lastAttemptAt: NOW,
    lastDeliveryAt: null,
    refreshRequestedAt: null,
    lastVerifiedAt: null,
    ...changes,
  };
}

/** Plain fakes of the three Prisma delegates the repository reads and writes. */
function fakeStore(
  webhook: RepositoryWebhookRow | null,
  credential: { encryptedToken: string; accountUsername: string | null; serverUrl: string | null } | null,
) {
  const rows = new Map<string, PendingWebhookDeregistrationRow & { nextAttemptAt: Date; createdAt: Date }>();
  let created = 0;
  const store: PendingWebhookDeregistrationStore = {
    gitRepositoryWebhook: { findUnique: async () => webhook },
    gitRepository: { findUnique: async () => ({ remoteUrl: REMOTE_URL }) },
    gitCredential: { findUnique: async () => credential },
    gitWebhookDeregistration: {
      async create(command: { data: PendingWebhookDeregistrationRowCreate }) {
        created += 1;
        const id = `row-${created}`;
        rows.set(id, { id, attempts: 0, createdAt: new Date(NOW.getTime() + created), ...command.data });
        return null;
      },
      async findMany(query) {
        return [...rows.values()]
          .filter((row) => row.nextAttemptAt.getTime() <= query.where.nextAttemptAt.lte.getTime())
          .toSorted((left, right) => left.createdAt.getTime() - right.createdAt.getTime())
          .slice(0, query.take);
      },
      findUnique: async (query) => rows.get(query.where.id) ?? null,
      async deleteMany(command) {
        return { count: rows.delete(command.where.id) ? 1 : 0 };
      },
      async updateMany(command) {
        const row = rows.get(command.where.id);
        if (row === undefined) return { count: 0 };
        rows.set(row.id, { ...row, attempts: row.attempts + 1, nextAttemptAt: command.data.nextAttemptAt });
        return { count: 1 };
      },
    },
  };
  return { store, rows };
}

describe('PrismaPendingWebhookDeregistrationRepository', () => {
  const encryption = new SessionEncryption({ encryptionKey: KEY });
  const ciphertext = encryption.encrypt('bbdc-token');
  const CREDENTIAL = { encryptedToken: ciphertext, accountUsername: 'jsmith', serverUrl: 'https://bitbucket.example.com' };

  it('copies the webhook, remote and still-encrypted credential so they survive the project deletion', async () => {
    const { store, rows } = fakeStore(webhookRow(), CREDENTIAL);
    const repository = new PrismaPendingWebhookDeregistrationRepository(store, encryption);

    expect(await repository.recordForProject(PROJECT_ID, NOW)).toBe(true);

    const [row] = rows.values();
    expect(row).toMatchObject({
      projectId: PROJECT_ID.value,
      webhookId: WEBHOOK_ID,
      provider: 'BITBUCKET_DATACENTER',
      remoteUrl: REMOTE_URL,
      providerHookId: '17',
      encryptedToken: ciphertext,
      accountUsername: 'jsmith',
      serverUrl: 'https://bitbucket.example.com',
      nextAttemptAt: NOW,
    });
  });

  it('records nothing when there is no webhook, no provider was ever asked, or no credential remains', async () => {
    for (const [webhook, credential] of [
      [null, CREDENTIAL],
      [webhookRow({ status: 'FAILED', providerHookId: null, failureReason: 'webhooks_disabled' }), CREDENTIAL],
      [webhookRow(), null],
    ] as const) {
      const { store, rows } = fakeStore(webhook, credential);
      expect(await new PrismaPendingWebhookDeregistrationRepository(store, encryption).recordForProject(PROJECT_ID, NOW)).toBe(false);
      expect(rows.size).toBe(0);
    }
  });

  it('lists due records with their ids, decrypts their credential, reschedules and forgets them', async () => {
    const { store } = fakeStore(webhookRow(), CREDENTIAL);
    const repository = new PrismaPendingWebhookDeregistrationRepository(store, encryption);
    await repository.recordForProject(PROJECT_ID, NOW);

    const [due] = await repository.findDue(NOW, 10);
    expect(due.projectId.equals(PROJECT_ID)).toBe(true);
    expect(due.webhookId.value).toBe(WEBHOOK_ID);
    expect(due.provider.value).toBe('bitbucket-datacenter');
    expect(due.attempts).toBe(0);
    expect(await repository.loadCredential(due.id)).toEqual({
      token: 'bbdc-token',
      accountUsername: 'jsmith',
      serverUrl: 'https://bitbucket.example.com',
    });

    const later = new Date(NOW.getTime() + 60_000);
    await repository.postpone(due.id, later);
    expect(await repository.findDue(NOW, 10)).toEqual([]);
    const [again] = await repository.findDue(later, 10);
    expect(again.attempts).toBe(1);

    await repository.remove(due.id);
    expect(await repository.findDue(later, 10)).toEqual([]);
    expect(await repository.loadCredential(due.id)).toBeNull();
  });
});
