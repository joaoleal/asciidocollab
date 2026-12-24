import { EXPIRED_RECORD_KINDS } from '../../../src';
import type { ExpiredRecordKind, ExpiredRecords } from '../../../src';

/** In-memory `ExpiredRecords`: each kind is only the moments its records ended. */
export class InMemoryExpiredRecords implements ExpiredRecords {
  /** When the records of each kind ended. */
  readonly endedAt = new Map<ExpiredRecordKind, Date[]>(EXPIRED_RECORD_KINDS.map((kind) => [kind, []]));

  async deleteBatch(kind: ExpiredRecordKind, before: Date, limit: number): Promise<number> {
    const all = this.endedAt.get(kind) ?? [];
    const doomed = new Set(all.filter((at) => at <= before).slice(0, limit));
    this.endedAt.set(kind, all.filter((at) => !doomed.has(at)));
    return doomed.size;
  }
}
