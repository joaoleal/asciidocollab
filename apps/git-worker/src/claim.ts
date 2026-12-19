import { AsyncLocalStorage } from 'node:async_hooks';

/**
 * Raised when work goes on after another worker has taken it over, or when that can not be ruled out.
 * Whoever took it over finishes it, so the only right thing to do is to stop.
 */
export class ClaimLostError extends Error {
  /** Creates the error with its fixed message. */
  constructor() {
    super('Another worker has taken this work over.');
    this.name = 'ClaimLostError';
  }
}

/** What a claim needs to know about the time it holds for. */
export interface ClaimOptions {
  /**
   * For how long after it was last confirmed a claim counts as held without asking again. Must be well
   * below the time after which others may take the work over.
   */
  readonly confirmedForMs: number;
  /** Reads the current time in epoch milliseconds; overridden only by tests. */
  readonly now?: () => number;
}

/**
 * One worker's hold on a piece of work that others may take over once they hear nothing from it. The
 * worker can not know by itself that this happened: it may have been suspended, or cut off from the
 * database, and simply goes on where it was. So it has to ask before each thing it changes.
 */
export class Claim {
  private confirmedAt: number;
  private lost = false;
  private refused = false;
  private version = 0;
  private renew: () => Promise<boolean>;
  private readonly now: () => number;

  /**
   * @param renew - Extends the hold and answers whether there still is one.
   * @param options - How long one answer is good for.
   */
  constructor(
    renew: () => Promise<boolean>,
    private readonly options: ClaimOptions,
  ) {
    this.now = options.now ?? Date.now;
    this.renew = renew;
    this.confirmedAt = this.now();
  }

  /**
   * Extends the hold. An answer that it is gone is final.
   *
   * @throws {Error} If no answer could be had; the hold may still be there.
   */
  async refresh(): Promise<void> {
    const { version } = this;
    const askedAt = this.now();
    const held = await this.renew();
    // An answer about a hold that has been replaced in the meantime says nothing about the present one.
    if (version !== this.version) return;
    if (held) this.confirmedAt = Math.max(this.confirmedAt, askedAt);
    else this.lost = true;
  }

  /**
   * Goes on under another hold on the same work, because this very worker was the one to take it over.
   *
   * @param renew - Extends the new hold.
   */
  replace(renew: () => Promise<boolean>): void {
    this.version += 1;
    this.renew = renew;
    this.confirmedAt = this.now();
    this.lost = false;
  }

  /** Whether another worker is known to have taken the work over. Asks nobody. */
  get isLost(): boolean {
    return this.lost;
  }

  /** Whether work has been stopped under this claim, which may have left it half done. */
  get hasStoppedWork(): boolean {
    return this.refused;
  }

  /**
   * Makes sure that the work is still this worker's, asking again when the last answer is too old.
   * Work that was stopped once stays stopped: the step that was refused is missing from it.
   *
   * @throws {ClaimLostError} If it is not, or if that could not be established.
   */
  async confirm(): Promise<void> {
    if (!this.refused && !this.lost && this.now() - this.confirmedAt >= this.options.confirmedForMs) {
      await this.refresh().catch(() => {
        this.refused = true;
      });
    }
    if (this.lost) this.refused = true;
    if (this.refused) throw new ClaimLostError();
  }
}

const claims = new AsyncLocalStorage<readonly Claim[]>();

/**
 * Runs work that must stop once `claim` is lost. Everything it changes goes through
 * {@link confirmClaim}, directly or through {@link underClaim}.
 *
 * @param claim - The hold the work is done under, on top of any it is already done under.
 * @param work - What to do, as long as the hold lasts.
 * @returns Whatever the work returns.
 */
export function runUnderClaim<T>(claim: Claim, work: () => Promise<T>): Promise<T> {
  return claims.run([...(claims.getStore() ?? []), claim], work);
}

/**
 * Makes sure that the running work is still this worker's. Does nothing for work that nobody can take
 * over, such as a read.
 *
 * @throws {ClaimLostError} If somebody has taken it over, or that can not be ruled out.
 */
export async function confirmClaim(): Promise<void> {
  for (const claim of claims.getStore() ?? []) await claim.confirm();
}

/**
 * Whether the running work is already known to be another worker's. Unlike {@link confirmClaim} it never
 * asks, so a long wait can look at it often without a short database outage ending the work.
 *
 * @returns False for work that nobody can take over as well.
 */
export function claimIsLost(): boolean {
  return (claims.getStore() ?? []).some((claim) => claim.isLost);
}

/**
 * Wraps an adapter whose methods all return promises, so that none of them does anything for work that
 * is no longer this worker's.
 *
 * @param adapter - A repository, store or client that the work changes something through.
 * @returns The same adapter, confirming the claim before every call.
 */
export function underClaim<T extends object>(adapter: T): T {
  return new Proxy(adapter, {
    get(target, property) {
      const member: unknown = Reflect.get(target, property, target);
      if (typeof member !== 'function') return member;
      return async (...parameters: unknown[]): Promise<unknown> => {
        await confirmClaim();
        return Reflect.apply(member, target, parameters);
      };
    },
  });
}
