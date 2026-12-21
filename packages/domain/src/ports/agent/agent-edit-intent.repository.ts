import type { AuditLog } from '../../entities/audit-log';
import type { AuditLogId } from '../../value-objects/ids/audit-log-id';

/**
 * The direct edits that are being made right now. A change lands in the live document before it can be
 * recorded, so what to record if nobody comes back to say how it ended is stored first: an edit whose
 * process died is then in the audit log as one that may have been made.
 */
export interface AgentEditIntentRepository {
  /**
   * Keeps the record an edit gets when nobody settles it.
   *
   * @param record - Says the edit may have been made; its id names the edit, its timestamp when it starts.
   * @returns Once kept; only then may the edit be made.
   * @throws {Error} Only on a storage failure.
   */
  begin(record: AuditLog): Promise<void>;

  /**
   * Forgets the kept record and stores how the edit ended in the audit log, as one step.
   *
   * @param id - The id of the kept record.
   * @param record - What to record, or null when the edit changed nothing.
   * @returns Once stored.
   * @throws {Error} Only on a storage failure; the edit is then still kept.
   */
  settle(id: AuditLogId, record: AuditLog | null): Promise<void>;

  /**
   * Moves the kept records of edits nobody settled to the audit log, each by one call only.
   *
   * @param startedBefore - The latest start of an edit that is given up on.
   * @returns How many there were.
   * @throws {Error} Only on a storage failure.
   */
  recordAbandoned(startedBefore: Date): Promise<number>;
}
