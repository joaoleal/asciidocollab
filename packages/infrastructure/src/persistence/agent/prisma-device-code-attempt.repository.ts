import { PrismaClient } from '@prisma/client';
import type {
  DeviceCodeAttemptCount,
  DeviceCodeAttemptRepository,
  DeviceCodeAttemptWindow,
} from '@asciidocollab/domain';

/**
 * Counts user-code entries in `device_code_attempts`, one row per key and window. The count moves by
 * one conditional `UPDATE … SET count = count + 1 … RETURNING`, which Postgres serialises on the row,
 * so racing entries each get their own count.
 */
export class PrismaDeviceCodeAttemptRepository implements DeviceCodeAttemptRepository {
  /** Wraps the shared Prisma client. */
  constructor(
    /** Client for the instance database. */
    private readonly prisma: PrismaClient,
  ) {}

  /**
   * @param key - `session:<id>` or `address:<sha256>`.
   * @param window - The current window and the lockout end to set.
   * @param limit - Attempts allowed in a window.
   * @returns The window's count after this attempt and the lockout, if any.
   * @throws {Error} Only on a storage failure.
   */
  async increment(key: string, window: DeviceCodeAttemptWindow, limit: number): Promise<DeviceCodeAttemptCount> {
    const where = { key, windowStart: window.start };
    // ON CONFLICT DO NOTHING: racing first attempts of the window all find the row afterwards.
    await this.prisma.deviceCodeAttempt.createMany({
      data: [{ key, windowStart: window.start, count: 0, expiresAt: window.end }],
      skipDuplicates: true,
    });
    const [counted] = await this.prisma.deviceCodeAttempt.updateManyAndReturn({ where, data: { count: { increment: 1 } } });
    if (counted === undefined) throw new Error('The attempt window vanished while it was counted');
    if (counted.count < limit) return { count: counted.count, lockedUntil: counted.lockedUntil };
    const expiresAt = new Date(Math.max(window.end.getTime(), window.lockUntil.getTime()));
    await this.prisma.deviceCodeAttempt.updateMany({ where, data: { lockedUntil: window.lockUntil, expiresAt } });
    return { count: counted.count, lockedUntil: new Date(window.lockUntil) };
  }

  /**
   * @param key - `session:<id>` or `address:<sha256>`.
   * @param at - The current time.
   * @returns The latest lockout end after `at`, or null.
   * @throws {Error} Only on a storage failure.
   */
  async lockedUntil(key: string, at: Date): Promise<Date | null> {
    const row = await this.prisma.deviceCodeAttempt.findFirst({
      where: { key, lockedUntil: { gt: at } },
      orderBy: { lockedUntil: 'desc' },
    });
    return row?.lockedUntil ?? null;
  }

  /**
   * @param at - The sweep's current time.
   * @returns How many records were forgotten.
   * @throws {Error} Only on a storage failure.
   */
  async expireBefore(at: Date): Promise<number> {
    const deleted = await this.prisma.deviceCodeAttempt.deleteMany({ where: { expiresAt: { lte: at } } });
    return deleted.count;
  }
}
