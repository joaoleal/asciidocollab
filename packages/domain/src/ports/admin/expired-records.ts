/** The kinds of records nobody deletes by hand, which would otherwise pile up forever. */
export const EXPIRED_RECORD_KINDS = [
  'sessions',
  'accountTokens',
  'invitations',
  'routineAgentActivity',
  'readNotifications',
  'notifications',
  'decidedActions',
  'emptyProposals',
  'agentUsage',
  'unapprovedAgentClients',
  'gitOperations',
] as const;

/** One of {@link EXPIRED_RECORD_KINDS}. */
export type ExpiredRecordKind = (typeof EXPIRED_RECORD_KINDS)[number];

/**
 * How many of a project's newest git operations of each kind stay whatever their age. Undoing a pull and
 * backing off from a failing remote both look back over the newest ones, at most twelve.
 */
export const GIT_OPERATIONS_KEPT_PER_KIND = 20;

/** Deletes records that have outlived their use. What counts as finished is part of each kind. */
export interface ExpiredRecords {
  /**
   * Deletes some records of one kind that ended by a moment, a batch at a time so that no statement holds
   * its locks for long.
   *
   * - `sessions`, `accountTokens`, `invitations`: past their expiry by then.
   * - `routineAgentActivity`: audit entries of agents' reads, sign-ins and edit sessions, never a change or decision.
   * - `readNotifications`, `notifications`: read by then; created by then, read or not.
   * - `decidedActions`: approval requests that ended by then, never one that waits or runs.
   * - `emptyProposals`: created by then, with no suggestion left.
   * - `agentUsage`: daily counts of days up to then.
   * - `unapprovedAgentClients`: programs that asked to be let in and wait since then, never one an administrator reviewed or decided about.
   * - `gitOperations`: ended by then, beyond the {@link GIT_OPERATIONS_KEPT_PER_KIND} newest of their project and kind.
   *
   * @param kind - Which records.
   * @param before - The latest moment at which a deleted record ended.
   * @param limit - Most records of each table to delete now.
   * @returns How many were deleted; fewer than the limit once nothing is left.
   * @throws {Error} Only on a storage failure.
   */
  deleteBatch(kind: ExpiredRecordKind, before: Date, limit: number): Promise<number>;
}
