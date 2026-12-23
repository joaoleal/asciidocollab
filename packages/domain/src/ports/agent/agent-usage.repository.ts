import { AgentGrantId } from '../../value-objects/ids/agent-grant-id';

/** What one attempt to spend an applied write from a grant's daily allowance produced. */
export interface AgentUsageConsumption {
  /** True when the write was counted; false when the day's allowance was already spent. */
  readonly consumed: boolean;
  /** Writes counted for the grant on the day, after this attempt. */
  readonly used: number;
}

/**
 * Formats the UTC calendar day a moment falls on, the key of the daily counter: a grant's day ends
 * at UTC midnight wherever its user is.
 *
 * @param at - Any moment.
 * @returns The day as `YYYY-MM-DD`.
 */
export function utcDay(at: Date): string {
  return at.toISOString().slice(0, 10);
}

/**
 * The daily counter of applied agent writes (edits, creations, uploads, deletes, moves, commits) per
 * grant. `consume` is an atomic check-and-increment by contract: however many API processes race on
 * one grant and day, the counter never passes the limit and every counted write was answered
 * `consumed: true`. A write is counted before it runs, so that the limit holds for writes running at
 * once, and `release` gives the count back when the write applied nothing.
 */
export interface AgentUsageRepository {
  /**
   * Counts one write if the grant has allowance left on the day.
   *
   * @param grantId - The grant the write is made under.
   * @param day - The UTC day, as {@link utcDay} formats it.
   * @param limit - The grant's writes per day.
   * @returns Whether the write was counted, and the day's count after the attempt.
   * @throws {Error} Only on a storage failure.
   */
  consume(grantId: AgentGrantId, day: string, limit: number): Promise<AgentUsageConsumption>;

  /**
   * Gives back one write counted on the day, for a write that applied nothing. Atomic like `consume`,
   * and never takes the count below zero.
   *
   * @param grantId - The grant the write was counted for.
   * @param day - The UTC day the write was counted on, as {@link utcDay} formats it.
   * @returns Resolves once the count is lowered, or at once when it is already zero.
   * @throws {Error} Only on a storage failure.
   */
  release(grantId: AgentGrantId, day: string): Promise<void>;

  /**
   * Reads the day's count without changing it, for the remaining-allowance header.
   *
   * @param grantId - The grant whose count is read.
   * @param day - The UTC day, as {@link utcDay} formats it.
   * @returns The writes counted on the day; 0 when none.
   * @throws {Error} Only on a storage failure.
   */
  usedOn(grantId: AgentGrantId, day: string): Promise<number>;
}
