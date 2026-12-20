import { PrismaClient } from '@prisma/client';
import { AgentGrantId } from '@asciidocollab/domain';
import type { AgentUsageConsumption, AgentUsageRepository } from '@asciidocollab/domain';

/**
 * Converts a `YYYY-MM-DD` day to the midnight-UTC instant Prisma stores in a `DATE` column.
 *
 * @param day - The UTC day.
 * @returns Midnight UTC of the day.
 * @throws {Error} When `day` is not a calendar date.
 */
function toDateColumn(day: string): Date {
  const date = new Date(`${day}T00:00:00.000Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== day) {
    throw new Error(`Not a calendar day: ${day}`);
  }
  return date;
}

/**
 * Counts applied agent writes per grant and UTC day in `agent_usage_days`. The increment is one
 * conditional `UPDATE … SET edits = edits + 1 WHERE edits < limit`, which Postgres serialises on the
 * row, so racing processes never take the count past the limit.
 */
export class PrismaAgentUsageRepository implements AgentUsageRepository {
  /** Wraps the shared Prisma client. */
  constructor(
    /** Client for the instance database. */
    private readonly prisma: PrismaClient,
  ) {}

  /**
   * @param grantId - The grant the write is made under.
   * @param day - The UTC day.
   * @param limit - The grant's writes per day.
   * @returns Whether the write was counted, and the day's count after the attempt.
   * @throws {Error} Only on a storage failure or a malformed day.
   */
  async consume(grantId: AgentGrantId, day: string, limit: number): Promise<AgentUsageConsumption> {
    const key = { grantId: grantId.value, day: toDateColumn(day) };
    // ON CONFLICT DO NOTHING: racing first writes of the day all find the row afterwards.
    await this.prisma.agentUsageDay.createMany({ data: [{ ...key, edits: 0 }], skipDuplicates: true });
    const [counted] = await this.prisma.agentUsageDay.updateManyAndReturn({
      where: { ...key, edits: { lt: limit } },
      data: { edits: { increment: 1 } },
    });
    if (counted !== undefined) return { consumed: true, used: counted.edits };
    return { consumed: false, used: await this.usedOn(grantId, day) };
  }

  /**
   * @param grantId - The grant whose count is read.
   * @param day - The UTC day.
   * @returns The writes counted on the day; 0 when none.
   * @throws {Error} Only on a storage failure or a malformed day.
   */
  async usedOn(grantId: AgentGrantId, day: string): Promise<number> {
    const row = await this.prisma.agentUsageDay.findUnique({
      where: { grantId_day: { grantId: grantId.value, day: toDateColumn(day) } },
    });
    return row?.edits ?? 0;
  }
}
