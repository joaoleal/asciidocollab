/** @file Counts that lapse with time, such as the failed authentications of an address. */
import { Refusal } from './refusal.js';

/** Most addresses whose failed authentications are counted at once; the oldest are forgotten first. */
const MAX_TRACKED_ADDRESSES = 10_000;
/** Most tokens of one address waiting to be shown live; past it a request is told to come back. */
const MAX_WAITING_PER_ADDRESS = 200;

/** Counts something by key, such as the failed authentications of an address, in fixed windows. */
export class WindowCounts {
  private readonly windows = new Map<string, { start: number; count: number }>();
  /** Tokens being shown live, per address, each of which may turn out to be a failure, and what waits for them. */
  private readonly attempts = new Map<string, { underWay: number; waiting: (() => void)[] }>();

  /**
   * @param max - How many are allowed per window.
   * @param windowMs - The window, in ms.
   */
  constructor(
    private readonly max: number,
    private readonly windowMs: number,
  ) {}

  /**
   * Tells whether an address has used up what it is allowed.
   *
   * @param address - The client address.
   * @param now - The time.
   * @returns True when it must wait.
   */
  limited(address: string, now: number): boolean {
    const window = this.windows.get(address);
    return window !== undefined && now - window.start < this.windowMs && window.count >= this.max;
  }

  /**
   * Shows a token live, with never more under way for its address than the failures it has left, so that
   * tokens tried all at once cannot pass the number tried one after another. The others wait their turn:
   * live tokens then all get it, and bad ones run into the limit. A refused token is counted here, once.
   *
   * @param address - The client address.
   * @param prove - Asks whether the token is live.
   * @returns What `prove` gave.
   * @throws {Refusal} What `prove` refused with, or 429 when the address has failed too often or too many wait.
   */
  async attempt<T>(address: string, prove: () => Promise<T>): Promise<T> {
    const attempts = this.attempts.get(address) ?? { underWay: 0, waiting: [] };
    this.attempts.set(address, attempts);
    for (;;) {
      const window = this.windows.get(address);
      const failed = window !== undefined && Date.now() - window.start < this.windowMs ? window.count : 0;
      if (failed + attempts.underWay < this.max) break;
      // At the limit with none under way there is nothing to wait for.
      if (failed >= this.max || attempts.waiting.length >= MAX_WAITING_PER_ADDRESS) {
        if (attempts.underWay === 0) this.attempts.delete(address);
        throw new Refusal(429, undefined, failed >= this.max ? undefined : 1);
      }
      await new Promise<void>((resolve) => attempts.waiting.push(resolve));
    }
    this.attempts.set(address, attempts);
    attempts.underWay += 1;
    try {
      return await prove();
    } catch (error) {
      if (error instanceof Refusal && error.status === 401) this.count(address, Date.now());
      throw error;
    } finally {
      attempts.underWay -= 1;
      if (attempts.underWay === 0 && attempts.waiting.length === 0) this.attempts.delete(address);
      for (const wake of attempts.waiting.splice(0)) wake();
    }
  }

  /**
   * Counts one more of an address.
   *
   * @param address - The client address.
   * @param now - The time.
   */
  count(address: string, now: number): void {
    const window = this.windows.get(address);
    if (window !== undefined && now - window.start < this.windowMs) {
      window.count += 1;
      return;
    }
    this.windows.delete(address);
    if (this.windows.size >= MAX_TRACKED_ADDRESSES) {
      const oldest = this.windows.keys().next();
      if (oldest.done !== true) this.windows.delete(oldest.value);
    }
    this.windows.set(address, { start: now, count: 1 });
  }
}
