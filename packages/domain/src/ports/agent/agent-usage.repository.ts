import { AgentGrantId } from '../../value-objects/ids/agent-grant-id';

/** What one attempt to spend an applied write from a grant's daily allowance produced. */
export interface AgentUsageConsumption {
  /** True when the write was counted; false when the day's allowance was already spent. */
  readonly consumed: boolean;
  /** Writes counted for the grant on the day, after this attempt. */
  readonly used: number;
  /**
   * Writes of the grant on the day that are counted but still running, after this attempt, read together
   * with `used`. While one runs, a count at the limit may yet drop: that write may give its count back.
   */
  readonly inFlight: number;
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
 * grant. `consume` and `reserve` are atomic check-and-increments by contract: however many API processes
 * race on one grant and day, the counter never passes the limit and every counted write was answered
 * `consumed: true`. A write is reserved before it runs, so that the limit holds for writes running at
 * once, and stays in flight until it ends: `settle` when it applied, `release`, which also gives the count
 * back, when it applied nothing. A reservation whose process died stays in flight until the day ends.
 */
export interface AgentUsageRepository {
  /**
   * Counts one write that already applied, if the grant has allowance left on the day; it is never in flight.
   *
   * @param grantId - The grant the write is made under.
   * @param day - The UTC day, as {@link utcDay} formats it.
   * @param limit - The grant's writes per day.
   * @returns Whether the write was counted, and the day's count and writes in flight after the attempt.
   * @throws {Error} Only on a storage failure.
   */
  consume(grantId: AgentGrantId, day: string, limit: number): Promise<AgentUsageConsumption>;

  /**
   * Counts one write about to run, if the grant has allowance left on the day, and marks it in flight.
   *
   * @param grantId - The grant the write is made under.
   * @param day - The UTC day, as {@link utcDay} formats it.
   * @param limit - The grant's writes per day.
   * @returns Whether the write was counted, and the day's count and writes in flight after the attempt.
   * @throws {Error} Only on a storage failure.
   */
  reserve(grantId: AgentGrantId, day: string, limit: number): Promise<AgentUsageConsumption>;

  /**
   * Ends a reserved write that applied: it keeps its count and is no longer in flight. Atomic like
   * `consume`, and never takes the writes in flight below zero.
   *
   * @param grantId - The grant the write was reserved for.
   * @param day - The UTC day it was reserved on, as {@link utcDay} formats it.
   * @returns Resolves once settled, or at once when nothing is in flight.
   * @throws {Error} Only on a storage failure.
   */
  settle(grantId: AgentGrantId, day: string): Promise<void>;

  /**
   * Ends a reserved write that applied nothing: gives its count back and it is no longer in flight. Atomic
   * like `consume`, and takes neither the count nor the writes in flight below zero.
   *
   * @param grantId - The grant the write was counted for.
   * @param day - The UTC day the write was counted on, as {@link utcDay} formats it.
   * @returns Resolves once the count is lowered, or at once when nothing is in flight.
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
