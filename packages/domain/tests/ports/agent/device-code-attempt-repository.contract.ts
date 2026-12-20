/**
 * @file Behaviour every `DeviceCodeAttemptRepository` adapter must show, run against the in-memory
 * fake here and against the Prisma adapter in `packages/infrastructure`.
 */
import type {
  DeviceCodeAttemptRepository,
  DeviceCodeAttemptWindow,
} from '../../../src/ports/agent/device-code-attempt.repository';

const START = new Date('2026-12-20T12:00:00.000Z');
const WINDOW: DeviceCodeAttemptWindow = {
  start: START,
  end: new Date('2026-12-20T12:15:00.000Z'),
  lockUntil: new Date('2026-12-20T12:30:00.000Z'),
};
const NEXT_WINDOW: DeviceCodeAttemptWindow = {
  start: new Date('2026-12-20T12:15:00.000Z'),
  end: new Date('2026-12-20T12:30:00.000Z'),
  lockUntil: new Date('2026-12-20T12:45:00.000Z'),
};

/**
 * Registers the contract's tests.
 *
 * @param makeRepository - Builds the adapter over an empty store; called before every test.
 */
export function describeDeviceCodeAttemptRepositoryContract(makeRepository: () => Promise<DeviceCodeAttemptRepository>): void {
  describe('DeviceCodeAttemptRepository contract', () => {
    let attempts: DeviceCodeAttemptRepository;

    beforeEach(async () => {
      attempts = await makeRepository();
    });

    it('counts attempts per key and window, and locks the key at the limit', async () => {
      expect(await attempts.increment('session:a', WINDOW, 3)).toEqual({ count: 1, lockedUntil: null });
      expect(await attempts.increment('session:a', WINDOW, 3)).toEqual({ count: 2, lockedUntil: null });
      expect(await attempts.increment('session:a', WINDOW, 3)).toEqual({ count: 3, lockedUntil: WINDOW.lockUntil });
      expect(await attempts.increment('session:b', WINDOW, 3)).toEqual({ count: 1, lockedUntil: null });
      expect(await attempts.lockedUntil('session:a', START)).toEqual(WINDOW.lockUntil);
      expect(await attempts.lockedUntil('session:b', START)).toBeNull();
    });

    it('keeps a lockout after its window ended, and lifts it when it lapses', async () => {
      for (let index = 0; index < 3; index += 1) await attempts.increment('address:x', WINDOW, 3);
      expect(await attempts.increment('address:x', NEXT_WINDOW, 3)).toEqual({ count: 1, lockedUntil: null });
      expect(await attempts.lockedUntil('address:x', NEXT_WINDOW.start)).toEqual(WINDOW.lockUntil);
      expect(await attempts.lockedUntil('address:x', WINDOW.lockUntil)).toBeNull();
    });

    it('counts every one of many racing attempts exactly once', async () => {
      const counts = await Promise.all(Array.from({ length: 15 }, () => attempts.increment('session:race', WINDOW, 100)));
      expect(counts.map((result) => result.count).toSorted((a, b) => a - b)).toEqual(
        Array.from({ length: 15 }, (_, index) => index + 1),
      );
    });

    it('forgets ended windows but not a lockout still in force', async () => {
      for (let index = 0; index < 3; index += 1) await attempts.increment('session:a', WINDOW, 3);
      await attempts.increment('session:b', WINDOW, 3);
      expect(await attempts.expireBefore(WINDOW.end)).toBe(1);
      expect(await attempts.lockedUntil('session:a', WINDOW.end)).toEqual(WINDOW.lockUntil);
      expect(await attempts.expireBefore(WINDOW.lockUntil)).toBe(1);
    });
  });
}
