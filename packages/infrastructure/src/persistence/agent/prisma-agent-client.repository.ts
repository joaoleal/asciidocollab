import { PrismaClient } from '@prisma/client';
import type { AgentClient as AgentClientRow } from '@prisma/client';
import { AgentClient, AgentClientId, Timestamps, UserId } from '@asciidocollab/domain';
import type { AgentClientRepository, ClientRequestLimits, ClientRequestOutcome } from '@asciidocollab/domain';
import { underRowLock } from '../row-locked-transaction';
import { serializable } from '../serializable-transaction';

/**
 * Rebuilds a client from its row, through the entity's own validation.
 *
 * @param row - The stored row.
 * @returns The client.
 */
function toDomain(row: AgentClientRow): AgentClient {
  return AgentClient.create(
    {
      id: AgentClientId.create(row.id),
      clientId: row.clientId,
      name: row.name,
      ownerUserId: row.ownerUserId === null ? null : UserId.create(row.ownerUserId),
      redirectUris: row.redirectUris,
      grantTypes: row.grantTypes,
      secretHash: row.secretHash,
      state: row.state,
      createdVia: row.createdVia,
      requestedByUserId: row.requestedByUserId === null ? null : UserId.create(row.requestedByUserId),
      reviewedAt: row.reviewedAt,
      fetchedAt: row.fetchedAt,
      fetchTriedAt: row.fetchTriedAt,
      changedSinceReview: row.changedSinceReview,
    },
    new Timestamps(row.createdAt, row.updatedAt),
  );
}

/**
 * Lists the columns that a change may rewrite.
 *
 * @param client - The client to store.
 * @returns Every column except the id and the creation time.
 */
function toColumns(client: AgentClient) {
  return {
    clientId: client.clientId,
    name: client.name,
    ownerUserId: client.ownerUserId?.value ?? null,
    redirectUris: [...client.redirectUris],
    grantTypes: [...client.grantTypes],
    secretHash: client.secretHash,
    state: client.state,
    createdVia: client.createdVia,
    requestedByUserId: client.requestedByUserId?.value ?? null,
    reviewedAt: client.reviewedAt,
    fetchedAt: client.fetchedAt,
    fetchTriedAt: client.fetchTriedAt,
    changedSinceReview: client.changedSinceReview,
    updatedAt: client.updatedAt,
  };
}

/**
 * Inserts a row unless its `clientId` is taken, which `ON CONFLICT DO NOTHING` settles without an error.
 *
 * @param prisma - The client or transaction to insert through.
 * @param client - The client to insert.
 * @returns Whether a row was inserted.
 */
async function insertNew(prisma: Pick<PrismaClient, 'agentClient'>, client: AgentClient): Promise<boolean> {
  const inserted = await prisma.agentClient.createMany({
    data: { id: client.id.value, createdAt: client.createdAt, ...toColumns(client) },
    skipDuplicates: true,
  });
  return inserted.count === 1;
}

/** Stores agent clients in the `agent_clients` table. */
export class PrismaAgentClientRepository implements AgentClientRepository {
  /** Wraps the shared Prisma client. */
  constructor(
    /** Client for the instance database. */
    private readonly prisma: PrismaClient,
  ) {}

  /**
   * @param client - The client as it should now be stored.
   * @returns Resolves once stored.
   * @throws {Error} If the public `clientId` belongs to another row (unique constraint).
   */
  async save(client: AgentClient): Promise<void> {
    await this.store(this.prisma, client);
  }

  /**
   * @param client - The client to insert.
   * @returns True when it was inserted, false when its `clientId` was known.
   * @throws {Error} Only on a storage failure.
   */
  async add(client: AgentClient): Promise<boolean> {
    return insertNew(this.prisma, client);
  }

  /**
   * Counts and inserts in one turn on the lock every request takes, so requests racing on any API process
   * each count the ones before them.
   *
   * @param client - The pending client, naming who asked.
   * @param limits - How many requests may wait.
   * @returns Whether it was inserted, was known, or met a limit.
   * @throws {DatabaseContentionError} When its turn does not come in time.
   * @throws {Error} On another storage failure.
   */
  async addRequest(client: AgentClient, limits: ClientRequestLimits): Promise<ClientRequestOutcome> {
    return underRowLock(this.prisma, { kind: 'client-requests' }, async (transaction) => {
      const { clientId, requestedByUserId } = client;
      if ((await transaction.agentClient.count({ where: { clientId } })) > 0) return 'exists';
      const waiting = { state: 'PENDING', createdVia: 'METADATA_DOCUMENT' } as const;
      if ((await transaction.agentClient.count({ where: waiting })) >= limits.inInstance) return 'limit';
      const own = requestedByUserId === null ? 0 : await transaction.agentClient.count({ where: { ...waiting, requestedByUserId: requestedByUserId.value } });
      if (own >= limits.perUser) return 'limit';
      return (await insertNew(transaction, client)) ? 'added' : 'exists';
    });
  }

  /**
   * Reads, changes and stores the client in one serializable transaction, which runs again on what another
   * writer stored when one got there first.
   *
   * @param id - The internal id.
   * @param apply - Computes the changed client from the stored one.
   * @returns The client before and after, or null when none has this id.
   * @throws {DatabaseContentionError} When it keeps losing against concurrent writers.
   * @throws {Error} What `apply` throws, or on another storage failure.
   */
  async change(id: AgentClientId, apply: (stored: AgentClient) => AgentClient): Promise<{ before: AgentClient; after: AgentClient } | null> {
    return serializable(this.prisma, async (transaction) => {
      const row = await transaction.agentClient.findUnique({ where: { id: id.value } });
      if (row === null) return null;
      const before = toDomain(row);
      const after = apply(before);
      await this.store(transaction, after);
      return { before, after };
    });
  }

  /** Inserts or replaces the row of a client. */
  private async store(prisma: Pick<PrismaClient, 'agentClient'>, client: AgentClient): Promise<void> {
    const data = toColumns(client);
    await prisma.agentClient.upsert({
      where: { id: client.id.value },
      create: { id: client.id.value, createdAt: client.createdAt, ...data },
      update: data,
    });
  }

  /**
   * @param id - The internal id.
   * @returns The client, or null.
   * @throws {Error} Only on a storage failure.
   */
  async findById(id: AgentClientId): Promise<AgentClient | null> {
    const row = await this.prisma.agentClient.findUnique({ where: { id: id.value } });
    return row === null ? null : toDomain(row);
  }

  /**
   * @param clientId - The public identifier.
   * @returns The client, or null.
   * @throws {Error} Only on a storage failure.
   */
  async findByClientId(clientId: string): Promise<AgentClient | null> {
    const row = await this.prisma.agentClient.findUnique({ where: { clientId } });
    return row === null ? null : toDomain(row);
  }

  /**
   * @returns Every client, newest first.
   * @throws {Error} Only on a storage failure.
   */
  async listAll(): Promise<AgentClient[]> {
    const rows = await this.prisma.agentClient.findMany({ orderBy: [{ createdAt: 'desc' }, { id: 'asc' }] });
    return rows.map((row) => toDomain(row));
  }
}
