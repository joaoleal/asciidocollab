import { PrismaClient } from '@prisma/client';
import type { AgentConsentDecisions } from '@asciidocollab/domain';

/**
 * Remembers decided consent requests in `agent_consent_decisions`, shared by every API process. Recording
 * is one `INSERT … ON CONFLICT DO NOTHING` on the primary key, so of racing decisions exactly one inserts.
 */
export class PrismaAgentConsentDecisions implements AgentConsentDecisions {
  /** Wraps the shared Prisma client. */
  constructor(
    /** Client for the instance database. */
    private readonly prisma: PrismaClient,
  ) {}

  /**
   * @param requestKey - A digest of the request id.
   * @param expiresAt - When the record may be forgotten.
   * @returns True when this call recorded the decision.
   * @throws {Error} Only on a storage failure.
   */
  async decideOnce(requestKey: string, expiresAt: Date): Promise<boolean> {
    const inserted = await this.prisma.agentConsentDecision.createMany({ data: [{ requestHash: requestKey, expiresAt }], skipDuplicates: true });
    return inserted.count === 1;
  }

  /**
   * @param at - The sweep's current time.
   * @returns How many records were forgotten.
   * @throws {Error} Only on a storage failure.
   */
  async expireBefore(at: Date): Promise<number> {
    const deleted = await this.prisma.agentConsentDecision.deleteMany({ where: { expiresAt: { lte: at } } });
    return deleted.count;
  }
}
