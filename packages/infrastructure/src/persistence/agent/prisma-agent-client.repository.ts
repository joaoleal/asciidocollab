import { PrismaClient } from '@prisma/client';
import type { AgentClient as AgentClientRow } from '@prisma/client';
import { AgentClient, AgentClientId, Timestamps, UserId } from '@asciidocollab/domain';
import type { AgentClientRepository } from '@asciidocollab/domain';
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
    },
    new Timestamps(row.createdAt, row.updatedAt),
  );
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
    const data = {
      clientId: client.clientId,
      name: client.name,
      ownerUserId: client.ownerUserId?.value ?? null,
      redirectUris: [...client.redirectUris],
      grantTypes: [...client.grantTypes],
      secretHash: client.secretHash,
      state: client.state,
      createdVia: client.createdVia,
      updatedAt: client.updatedAt,
    };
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
