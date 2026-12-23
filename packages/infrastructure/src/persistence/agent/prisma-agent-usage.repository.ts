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
 * row, so racing processes never take the count past the limit; a reservation raises `inFlight` in the
 * same statement, and settling or releasing lowers it the same way. A refusal reads `edits` and `inFlight`
 * together in one row read, so a refusal that finds nothing in flight saw writes that applied fill the day.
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
   * @returns Whether the write was counted, and the day's count and writes in flight after the attempt.
   * @throws {Error} Only on a storage failure or a malformed day.
   */
  async consume(grantId: AgentGrantId, day: string, limit: number): Promise<AgentUsageConsumption> {
    return this.count(grantId, day, limit, 0);
  }

  /**
   * @param grantId - The grant the write is made under.
   * @param day - The UTC day.
   * @param limit - The grant's writes per day.
   * @returns Whether the write was counted, and the day's count and writes in flight after the attempt.
   * @throws {Error} Only on a storage failure or a malformed day.
   */
  async reserve(grantId: AgentGrantId, day: string, limit: number): Promise<AgentUsageConsumption> {
    return this.count(grantId, day, limit, 1);
  }

  /**
   * Lowers the writes in flight in one conditional `UPDATE … WHERE "inFlight" > 0`, serialised on the row.
   *
   * @param grantId - The grant the write was reserved for.
   * @param day - The UTC day it was reserved on.
   * @returns Resolves once settled, or when nothing was in flight.
   * @throws {Error} Only on a storage failure or a malformed day.
   */
  async settle(grantId: AgentGrantId, day: string): Promise<void> {
    await this.prisma.agentUsageDay.updateMany({
      where: { grantId: grantId.value, day: toDateColumn(day), inFlight: { gt: 0 } },
      data: { inFlight: { decrement: 1 } },
    });
  }

  /**
   * Lowers the count and the writes in flight in one conditional `UPDATE … WHERE edits > 0 AND
   * "inFlight" > 0`, serialised on the row like the increment, so a release racing other writes keeps both
   * exact.
   *
   * @param grantId - The grant the write was reserved for.
   * @param day - The UTC day it was reserved on.
   * @returns Resolves once lowered, or when there was nothing to lower.
   * @throws {Error} Only on a storage failure or a malformed day.
   */
  async release(grantId: AgentGrantId, day: string): Promise<void> {
    await this.prisma.agentUsageDay.updateMany({
      where: { grantId: grantId.value, day: toDateColumn(day), edits: { gt: 0 }, inFlight: { gt: 0 } },
      data: { edits: { decrement: 1 }, inFlight: { decrement: 1 } },
    });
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

  /** Counts one write if there is room, raising the writes in flight by `running`; reads the row on a refusal. */
  private async count(grantId: AgentGrantId, day: string, limit: number, running: 0 | 1): Promise<AgentUsageConsumption> {
    const key = { grantId: grantId.value, day: toDateColumn(day) };
    // ON CONFLICT DO NOTHING: racing first writes of the day all find the row afterwards.
    await this.prisma.agentUsageDay.createMany({ data: [{ ...key, edits: 0 }], skipDuplicates: true });
    const [counted] = await this.prisma.agentUsageDay.updateManyAndReturn({
      where: { ...key, edits: { lt: limit } },
      data: { edits: { increment: 1 }, inFlight: { increment: running } },
    });
    if (counted !== undefined) return { consumed: true, used: counted.edits, inFlight: counted.inFlight };
    const row = await this.prisma.agentUsageDay.findUnique({ where: { grantId_day: key } });
    return { consumed: false, used: row?.edits ?? 0, inFlight: row?.inFlight ?? 0 };
  }
}
