import { PrismaClient } from '@prisma/client';
import type { DpopReplayCache } from '@asciidocollab/domain';

/**
 * Remembers accepted DPoP proofs in `dpop_proof_replays`, shared by every API process. Recording is one
 * `INSERT … ON CONFLICT DO NOTHING` on the `(jti, jkt)` key, so of racing copies of a proof exactly one
 * inserts the row.
 */
export class PrismaDpopReplayCache implements DpopReplayCache {
  /** Wraps the shared Prisma client. */
  constructor(
    /** Client for the instance database. */
    private readonly prisma: PrismaClient,
  ) {}

  /**
   * @param jti - The proof's unique id.
   * @param jkt - Thumbprint of the key that signed it.
   * @param expiresAt - When the record may be forgotten.
   * @returns True when the proof was recorded before.
   * @throws {Error} Only on a storage failure.
   */
  async seenBefore(jti: string, jkt: string, expiresAt: Date): Promise<boolean> {
    const inserted = await this.prisma.dpopProofReplay.createMany({ data: [{ jti, jkt, expiresAt }], skipDuplicates: true });
    return inserted.count === 0;
  }

  /**
   * @param at - The sweep's current time.
   * @returns How many records were forgotten.
   * @throws {Error} Only on a storage failure.
   */
  async expireBefore(at: Date): Promise<number> {
    const deleted = await this.prisma.dpopProofReplay.deleteMany({ where: { expiresAt: { lte: at } } });
    return deleted.count;
  }
}
