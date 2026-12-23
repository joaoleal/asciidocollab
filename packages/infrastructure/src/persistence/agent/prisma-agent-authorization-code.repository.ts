import { PrismaClient } from '@prisma/client';
import type { AgentAuthorizationCode as CodeRow } from '@prisma/client';
import { AgentClientId, AgentGrantId, UserId } from '@asciidocollab/domain';
import type {
  AgentAuthorizationCodeRecord,
  AgentAuthorizationCodeRepository,
  AuthorizationCodeConsumption,
} from '@asciidocollab/domain';
import { consentedAccessFromJson, consentedAccessToJson } from './agent-credential-json';

/**
 * Rebuilds a code record from its row.
 *
 * @param row - The stored row.
 * @returns The domain's view of the row, with ids wrapped and `requested` parsed.
 * @throws {Error} When the row has no grant, which only a code issued outside the consent could lack.
 */
function toRecord(row: CodeRow): AgentAuthorizationCodeRecord {
  if (row.grantId === null) throw new Error('An authorization code must name the grant its consent created');
  return {
    id: row.id,
    codeHash: row.codeHash,
    agentClientId: AgentClientId.create(row.agentClientId),
    userId: UserId.create(row.userId),
    grantId: AgentGrantId.create(row.grantId),
    requested: consentedAccessFromJson(row.requested),
    redirectUri: row.redirectUri,
    codeChallenge: row.codeChallenge,
    dpopJkt: row.dpopJkt,
    resource: row.resource,
    expiresAt: row.expiresAt,
    usedAt: row.usedAt,
  };
}

/**
 * Stores authorization codes as SHA-256 hashes in `agent_authorization_codes`. Using a code is one
 * conditional `UPDATE … WHERE usedAt IS NULL`, so exactly one of racing exchanges uses it.
 */
export class PrismaAgentAuthorizationCodeRepository implements AgentAuthorizationCodeRepository {
  /** Wraps the shared Prisma client. */
  constructor(
    /** Client for the instance database. */
    private readonly prisma: PrismaClient,
  ) {}

  /**
   * @param code - The code's record.
   * @returns Resolves once stored.
   * @throws {Error} If the hash is taken, or on a storage failure.
   */
  async save(code: AgentAuthorizationCodeRecord): Promise<void> {
    await this.prisma.agentAuthorizationCode.create({
      data: {
        id: code.id,
        codeHash: code.codeHash,
        agentClientId: code.agentClientId.value,
        userId: code.userId.value,
        grantId: code.grantId.value,
        requested: consentedAccessToJson(code.requested),
        redirectUri: code.redirectUri,
        codeChallenge: code.codeChallenge,
        dpopJkt: code.dpopJkt,
        resource: code.resource,
        expiresAt: code.expiresAt,
        usedAt: code.usedAt,
      },
    });
  }

  /**
   * @param codeHash - Hex SHA-256 of the presented code.
   * @returns The stored record, or null.
   * @throws {Error} Only on a storage failure.
   */
  async findByHash(codeHash: string): Promise<AgentAuthorizationCodeRecord | null> {
    const row = await this.prisma.agentAuthorizationCode.findUnique({ where: { codeHash } });
    return row === null ? null : toRecord(row);
  }

  /**
   * @param codeHash - Hex SHA-256 of the presented code.
   * @param at - When it is presented.
   * @returns What the exchange found.
   * @throws {Error} Only on a storage failure.
   */
  async consume(codeHash: string, at: Date): Promise<AuthorizationCodeConsumption> {
    const [used] = await this.prisma.agentAuthorizationCode.updateManyAndReturn({
      where: { codeHash, usedAt: null, expiresAt: { gt: at } },
      data: { usedAt: at },
    });
    if (used !== undefined) return { outcome: 'consumed', code: toRecord(used) };
    const row = await this.prisma.agentAuthorizationCode.findUnique({ where: { codeHash } });
    if (row === null) return { outcome: 'unknown' };
    if (row.usedAt !== null) return { outcome: 'reused', code: toRecord(row) };
    return { outcome: 'expired', code: toRecord(row) };
  }

  /**
   * @param at - The sweep's current time.
   * @returns How many codes were forgotten.
   * @throws {Error} Only on a storage failure.
   */
  async expireBefore(at: Date): Promise<number> {
    const deleted = await this.prisma.agentAuthorizationCode.deleteMany({ where: { expiresAt: { lte: at } } });
    return deleted.count;
  }
}
