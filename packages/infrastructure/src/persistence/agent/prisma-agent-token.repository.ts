import { PrismaClient } from '@prisma/client';
import type { AgentToken as AgentTokenRow } from '@prisma/client';
import { AgentGrantId } from '@asciidocollab/domain';
import type { AgentTokenRecord, AgentTokenRepository, RefreshRotation } from '@asciidocollab/domain';

/**
 * Rebuilds a token record from its row.
 *
 * @param row - The stored row.
 * @returns The domain's view of the row, with the grant id wrapped.
 */
function toRecord(row: AgentTokenRow): AgentTokenRecord {
  return {
    id: row.id,
    tokenHash: row.tokenHash,
    grantId: AgentGrantId.create(row.grantId),
    kind: row.kind,
    audience: row.audience,
    familyId: row.familyId,
    expiresAt: row.expiresAt,
    usedAt: row.usedAt,
    subjectTokenId: row.subjectTokenId,
  };
}

/**
 * Stores agent tokens as SHA-256 hashes in `agent_tokens`. Revoking deletes the row; the foreign key
 * from an exchanged token to its subject cascades, so the exchanged tokens go with it. Spending a
 * refresh token is one conditional `UPDATE … WHERE usedAt IS NULL`, which Postgres serialises on the
 * row, so exactly one of racing renewals spends it.
 */
export class PrismaAgentTokenRepository implements AgentTokenRepository {
  /** Wraps the shared Prisma client. */
  constructor(
    /** Client for the instance database. */
    private readonly prisma: PrismaClient,
  ) {}

  /**
   * @param token - The token's record.
   * @returns Resolves once stored.
   * @throws {Error} If the hash or id is taken, or on a storage failure.
   */
  async save(token: AgentTokenRecord): Promise<void> {
    await this.prisma.agentToken.create({
      data: {
        id: token.id,
        tokenHash: token.tokenHash,
        grantId: token.grantId.value,
        kind: token.kind,
        audience: token.audience,
        familyId: token.familyId,
        expiresAt: token.expiresAt,
        usedAt: token.usedAt,
        subjectTokenId: token.subjectTokenId,
      },
    });
  }

  /**
   * @param tokenHash - Hex SHA-256 of the presented token.
   * @returns The token, or null.
   * @throws {Error} Only on a storage failure.
   */
  async findByHash(tokenHash: string): Promise<AgentTokenRecord | null> {
    const row = await this.prisma.agentToken.findUnique({ where: { tokenHash } });
    return row === null ? null : toRecord(row);
  }

  /**
   * @param id - The token's row id.
   * @returns The token, or null.
   * @throws {Error} Only on a storage failure.
   */
  async findById(id: string): Promise<AgentTokenRecord | null> {
    const row = await this.prisma.agentToken.findUnique({ where: { id } });
    return row === null ? null : toRecord(row);
  }

  /**
   * @param tokenHash - Hex SHA-256 of the presented refresh token.
   * @param at - When the renewal is made.
   * @returns What the renewal found.
   * @throws {Error} Only on a storage failure.
   */
  async rotateRefresh(tokenHash: string, at: Date): Promise<RefreshRotation> {
    const [spent] = await this.prisma.agentToken.updateManyAndReturn({
      where: { tokenHash, kind: 'REFRESH', usedAt: null, expiresAt: { gt: at } },
      data: { usedAt: at },
    });
    if (spent !== undefined) return { outcome: 'rotated', token: toRecord(spent) };
    const row = await this.prisma.agentToken.findUnique({ where: { tokenHash } });
    if (row?.kind !== 'REFRESH') return { outcome: 'unknown' };
    if (row.usedAt !== null) return { outcome: 'reused', token: toRecord(row) };
    return { outcome: 'expired', token: toRecord(row) };
  }

  /**
   * @param tokenHash - Hex SHA-256 of the token.
   * @returns The revoked token, or null.
   * @throws {Error} Only on a storage failure.
   */
  async revoke(tokenHash: string): Promise<AgentTokenRecord | null> {
    const row = await this.prisma.agentToken.findUnique({ where: { tokenHash } });
    if (row === null) return null;
    const deleted = await this.prisma.agentToken.deleteMany({ where: { id: row.id } });
    return deleted.count === 1 ? toRecord(row) : null;
  }

  /**
   * @param grantId - The grant whose tokens end.
   * @returns How many tokens were revoked.
   * @throws {Error} Only on a storage failure.
   */
  async revokeAllForGrant(grantId: AgentGrantId): Promise<number> {
    const deleted = await this.prisma.agentToken.deleteMany({ where: { grantId: grantId.value } });
    return deleted.count;
  }

  /**
   * @param grantId - The grant that ends later now.
   * @param expiresAt - When it ends.
   * @returns Resolves once stored.
   * @throws {Error} Only on a storage failure.
   */
  async moveRefreshExpiry(grantId: AgentGrantId, expiresAt: Date): Promise<void> {
    await this.prisma.agentToken.updateMany({ where: { grantId: grantId.value, kind: 'REFRESH', usedAt: null }, data: { expiresAt } });
  }

  /**
   * @param at - The sweep's current time.
   * @returns How many tokens were forgotten.
   * @throws {Error} Only on a storage failure.
   */
  async expireBefore(at: Date): Promise<number> {
    const deleted = await this.prisma.agentToken.deleteMany({ where: { expiresAt: { lte: at } } });
    return deleted.count;
  }
}
