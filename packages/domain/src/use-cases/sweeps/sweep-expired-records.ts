import { EXPIRED_RECORD_KINDS } from '../../ports/admin/expired-records';
import type { ExpiredRecordKind, ExpiredRecords } from '../../ports/admin/expired-records';
import type { Logger } from '../../ports/observability/logger';
import type { Clock } from '../../ports/time/clock';

/** Milliseconds in a day. */
const DAY_MS = 86_400_000;

/** Kinds that are of no use from the moment they expire, so there is no time to keep them for. */
type UselessOnceExpired = 'sessions' | 'accountTokens';

/** For how many days each kind is kept after it ended. */
export type RecordRetentionDays = Readonly<Record<Exclude<ExpiredRecordKind, UselessOnceExpired>, number>>;

/** What the clean-up needs. */
export interface SweepExpiredRecordsDependencies {
  /** The records. */
  readonly records: ExpiredRecords;
  /** How long each kind is kept. */
  readonly retentionDays: RecordRetentionDays;
  /** Most records one statement deletes. */
  readonly batchSize: number;
  /** The time of the clean-up. */
  readonly clock: Clock;
  /** Sink for a kind whose clean-up failed. */
  readonly logger: Logger;
}

/**
 * Deletes what nobody deletes by hand once it has been kept long enough. Changes, decisions and refusals
 * in the audit log are never among it.
 */
export class SweepExpiredRecordsUseCase {
  /**
   * @param deps - The records, how long each kind is kept, and the clock.
   */
  constructor(private readonly deps: SweepExpiredRecordsDependencies) {}

  /**
   * Runs one clean-up. A kind that fails is logged and keeps none of the others from being cleaned up.
   *
   * @returns How many records of each kind were deleted, leaving out kinds with none.
   */
  async execute(): Promise<Partial<Record<ExpiredRecordKind, number>>> {
    const { retentionDays, clock, logger } = this.deps;
    const now = clock.now().getTime();
    const daysOf: Readonly<Record<ExpiredRecordKind, number>> = { ...retentionDays, sessions: 0, accountTokens: 0 };
    const deleted: Partial<Record<ExpiredRecordKind, number>> = {};
    for (const kind of EXPIRED_RECORD_KINDS) {
      try {
        const count = await this.deleteAll(kind, new Date(now - daysOf[kind] * DAY_MS));
        if (count > 0) deleted[kind] = count;
      } catch (error) {
        logger.warn('cleaning up old records failed', { error, kind });
      }
    }
    return deleted;
  }

  /** Deletes batch after batch until one comes back short. */
  private async deleteAll(kind: ExpiredRecordKind, before: Date): Promise<number> {
    const { records, batchSize } = this.deps;
    let total = 0;
    let count: number;
    do {
      count = await records.deleteBatch(kind, before, batchSize);
      total += count;
    } while (count >= batchSize);
    return total;
  }
}
