import type { AuditLog } from '../../../src/entities/audit-log';
import type { AuditLogRepository } from '../../../src/ports/admin/audit-log.repository';
import type { AgentEditIntentRepository } from '../../../src/ports/agent/agent-edit-intent.repository';
import type { AuditLogId } from '../../../src/value-objects/ids/audit-log-id';

/** In-memory `AgentEditIntentRepository`; each step takes its rows without an `await`, so it is atomic. */
export class InMemoryAgentEditIntentRepository implements AgentEditIntentRepository {
  /** The edits that run, by the id of the record kept for each. */
  readonly storage = new Map<string, AuditLog>();

  /**
   * @param auditLog - Where records end up.
   */
  constructor(private readonly auditLog: Pick<AuditLogRepository, 'save'>) {}

  async begin(record: AuditLog): Promise<void> {
    this.storage.set(record.id.value, record);
  }

  async settle(id: AuditLogId, record: AuditLog | null): Promise<void> {
    if (record !== null) await this.auditLog.save(record);
    this.storage.delete(id.value);
  }

  async recordAbandoned(startedBefore: Date): Promise<number> {
    const abandoned = [...this.storage.values()].filter(({ timestamp }) => timestamp.getTime() <= startedBefore.getTime());
    for (const { id } of abandoned) this.storage.delete(id.value);
    for (const record of abandoned) await this.auditLog.save(record);
    return abandoned.length;
  }
}
