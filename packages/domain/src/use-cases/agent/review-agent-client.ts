import { AUDIT_AGENT_CLIENT_REVIEWED } from '../../audit-actions';
import type { AgentClient } from '../../entities/agent/agent-client';
import { AgentClientNotFoundError } from '../../errors/agent/agent-client-not-found';
import { AgentStateTransitionError } from '../../errors/agent/agent-state-transition';
import type { ClientPageRefusedError } from '../../errors/agent/client-page-refused';
import type { PermissionDeniedError } from '../../errors/common/permission-denied';
import type { ClientMetadataFetcher } from '../../ports/agent/client-metadata-fetcher';
import { announceAgentsChanged } from '../../services/announce-agents-changed';
import type { Result } from '../../types/result';
import { recordAuditSuccess } from '../audit-recording';
import { requireAdministrator } from './require-administrator';
import type { AgentClientAction, ManageAgentClientsDependencies } from './manage-agent-clients';

/** The stores and services a review touches. */
export interface ReviewAgentClientDependencies
  extends Pick<ManageAgentClientsDependencies, 'users' | 'clients' | 'grants' | 'work' | 'events' | 'auditLogs' | 'clock' | 'logger'> {
  /** Reads the program's ID page. */
  readonly pages: ClientMetadataFetcher;
}

/** Every way a review ends without the page's values stored. */
export type ReviewAgentClientError = PermissionDeniedError | AgentClientNotFoundError | AgentStateTransitionError | ClientPageRefusedError;

/**
 * Reads a program's ID page because an administrator asked, and stores the name and return addresses it gives. The
 * administrator then approves what is shown. An approved program that now names itself differently or sends access
 * elsewhere waits for approval again: its agents are refused and its open work ends until then. So does a suspended one,
 * which can then only be approved, not reinstated.
 */
export class ReviewAgentClientUseCase {
  /**
   * @param deps - Users, clients, the page reader, grants, open work, events, audit and clock.
   */
  constructor(private readonly deps: ReviewAgentClientDependencies) {}

  /**
   * Reviews the client.
   *
   * @param action - Who reviews which client.
   * @returns The client as now stored, a refusal for anyone but an administrator, "not found", a transition error for a client that was removed or has no ID page,
   *   or why the page cannot be used, which leaves the client as it was.
   * @throws {Error} Only on a storage failure.
   */
  async execute(action: AgentClientAction): Promise<Result<AgentClient, ReviewAgentClientError>> {
    const denied = await requireAdministrator(this.deps, action, { type: 'AgentClient', id: action.agentClientId.value });
    if (denied !== null) return { success: false, error: denied };
    const client = await this.deps.clients.findById(action.agentClientId);
    if (client === null) return { success: false, error: new AgentClientNotFoundError() };
    if (client.state === 'REMOVED') return { success: false, error: new AgentStateTransitionError('A removed agent client cannot be reviewed') };
    if (client.idPage === null) return { success: false, error: new AgentStateTransitionError('This program has no ID page to review') };
    const read = await this.deps.pages.fetch(client.idPage);
    if (!read.success) {
      await this.record(action, client, { outcome: read.error.reason });
      return read;
    }
    let changed: { before: AgentClient; after: AgentClient } | null;
    try {
      changed = await this.deps.clients.change(client.id, (stored) => stored.review(read.value, this.deps.clock.now()));
    } catch (error) {
      if (error instanceof AgentStateTransitionError) return { success: false, error };
      throw error;
    }
    if (changed === null) return { success: false, error: new AgentClientNotFoundError() };
    const { before, after } = changed;
    await this.record(action, after, { outcome: 'stored', from: before.state, to: after.state, redirectUris: [...after.redirectUris] });
    if (before.isUsable() && !after.isUsable()) {
      await this.deps.work.stop({ kind: 'client', agentClientId: after.id }, 'client_not_allowed');
      announceAgentsChanged(this.deps.events, await this.deps.grants.listForClient(after.id));
    }
    return { success: true, value: after };
  }

  /** Audits a review, whether or not the page could be used. */
  private async record(action: AgentClientAction, client: AgentClient, result: Record<string, unknown>): Promise<void> {
    await recordAuditSuccess(
      this.deps.auditLogs,
      {
        actorId: action.actorId,
        projectId: null,
        action: AUDIT_AGENT_CLIENT_REVIEWED,
        resourceType: 'AgentClient',
        resourceId: client.id.value,
        metadata: { agentClientId: client.id.value, clientId: client.clientId, name: client.name, ...result },
        ...(action.context === undefined ? {} : { context: action.context }),
      },
      this.deps.logger,
    );
  }
}
