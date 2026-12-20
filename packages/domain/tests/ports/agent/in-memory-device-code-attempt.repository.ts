import type {
  DeviceCodeAttemptCount,
  DeviceCodeAttemptRepository,
  DeviceCodeAttemptWindow,
} from '../../../src/ports/agent/device-code-attempt.repository';

/** One window's count as the fake keeps it. */
interface StoredAttempt {
  readonly key: string;
  readonly count: number;
  readonly lockedUntil: Date | null;
  readonly expiresAt: Date;
}

/** Attempt counts in memory, keyed by key and window start. */
export class InMemoryDeviceCodeAttemptRepository implements DeviceCodeAttemptRepository {
  private readonly attempts = new Map<string, StoredAttempt>();

  /** @inheritdoc */
  async increment(key: string, window: DeviceCodeAttemptWindow, limit: number): Promise<DeviceCodeAttemptCount> {
    const id = `${key} ${window.start.toISOString()}`;
    const previous = this.attempts.get(id);
    const count = (previous?.count ?? 0) + 1;
    const lockedUntil = count >= limit ? new Date(window.lockUntil) : (previous?.lockedUntil ?? null);
    const expiresAt = new Date(Math.max(window.end.getTime(), lockedUntil?.getTime() ?? 0));
    this.attempts.set(id, { key, count, lockedUntil, expiresAt });
    return { count, lockedUntil };
  }

  /** @inheritdoc */
  async lockedUntil(key: string, at: Date): Promise<Date | null> {
    let latest: Date | null = null;
    for (const stored of this.attempts.values()) {
      const until = stored.lockedUntil;
      if (stored.key === key && until !== null && until.getTime() > at.getTime() && (latest === null || until > latest)) {
        latest = until;
      }
    }
    return latest === null ? null : new Date(latest);
  }

  /** @inheritdoc */
  async expireBefore(at: Date): Promise<number> {
    let forgotten = 0;
    for (const [id, stored] of this.attempts) {
      if (stored.expiresAt.getTime() <= at.getTime()) {
        this.attempts.delete(id);
        forgotten += 1;
      }
    }
    return forgotten;
  }
}
