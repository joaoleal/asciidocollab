import { AUDIT_AGENT_CLIENT_PAGE_CHANGED } from '../../audit-actions';
import type { AgentClient } from '../../entities/agent/agent-client';
import type { AuditLogRepository } from '../../ports/admin/audit-log.repository';
import type { AgentClientRepository } from '../../ports/agent/agent-client.repository';
import type { ClientMetadataFetcher } from '../../ports/agent/client-metadata-fetcher';
import type { Logger } from '../../ports/observability/logger';
import type { Clock } from '../../ports/time/clock';
import { recordAuditSuccess } from '../audit-recording';

/** What a refresh reads and writes. */
export interface RefreshClientMetadataDependencies {
  /** Registered clients. */
  readonly clients: AgentClientRepository;
  /** Reads the program's ID page. */
  readonly pages: ClientMetadataFetcher;
  /** The audit log, for a page that changed. */
  readonly auditLogs: AuditLogRepository;
  /** The time of the read. */
  readonly clock: Clock;
  /** Told of a page that could not be read, and of an audit write that failed. */
  readonly logger?: Logger;
}

/**
 * Reads an approved program's ID page again when its stored copy is older than a day, as a person signs in to connect
 * it. The read is claimed in the store, so one runs at a time per program across every server. A failed read keeps the
 * copy, and is not tried again for ten minutes. A new name or return host is flagged for an administrator, not used.
 */
export class RefreshClientMetadataUseCase {
  /**
   * @param deps - Clients, the page reader, audit and clock.
   */
  constructor(private readonly deps: RefreshClientMetadataDependencies) {}

  /**
   * Refreshes the client's copy if one is due.
   *
   * @param client - The client as just read; most are answered from it without touching the store.
   * @returns Resolves once the copy is as fresh as it can be; a page that cannot be read is no failure.
   * @throws {Error} Only on a storage failure.
   */
  async execute(client: AgentClient): Promise<void> {
    const at = this.deps.clock.now();
    if (client.idPage === null || client.claimPageRead(at) === null) return;
    let claimed = false;
    await this.deps.clients.change(client.id, (stored) => {
      const claim = stored.claimPageRead(at);
      claimed = claim !== null;
      return claim ?? stored;
    });
    if (!claimed) return;
    const read = await this.deps.pages.fetch(client.idPage);
    if (!read.success) {
      this.deps.logger?.warn('an agent client ID page could not be read again', { agentClientId: client.id.value, reason: read.error.reason });
      return;
    }
    const changed = await this.deps.clients.change(client.id, (stored) => stored.refresh(read.value, at));
    if (changed === null || changed.before.updatedAt.getTime() === changed.after.updatedAt.getTime()) return;
    const { after } = changed;
    await recordAuditSuccess(
      this.deps.auditLogs,
      {
        actorId: null,
        projectId: null,
        action: AUDIT_AGENT_CLIENT_PAGE_CHANGED,
        resourceType: 'AgentClient',
        resourceId: after.id.value,
        metadata: {
          agentClientId: after.id.value,
          clientId: after.clientId,
          name: after.name,
          needsReview: after.changedSinceReview,
          redirectUris: [...after.redirectUris],
        },
      },
      this.deps.logger,
    );
  }
}
