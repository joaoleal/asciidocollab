import type { AgentClientState } from '@asciidocollab/primitives';
import type { AgentClient } from '../../entities/agent/agent-client';
import { AgentOAuthError } from '../../errors/agent/agent-oauth-error';
import type { AgentRefusedError } from '../../errors/agent/agent-refused';
import type { AgentClientRepository } from '../../ports/agent/agent-client.repository';
import type { InstanceAgentSettings } from '../../services/instance-agent-settings';
import type { Result } from '../../types/result';
import { ClientIdPage } from '../../value-objects/agent/client-id-page';
import { refuseWhileAgentsOff } from './oauth-request';

/** Where a program stands with the administrators; `unknown` is one nobody asked for yet. */
export type AgentRequestStanding = 'unknown' | 'waiting' | 'suspended' | 'removed' | 'approved';

/** A program as a person who wants to connect it may see it. */
export interface AgentRequestView {
  /** The program's `client_id`. */
  readonly clientId: string;
  /** Host of its ID page, or null for a program without one. */
  readonly host: string | null;
  /** Its name, or null while no administrator has read the ID page it comes from. */
  readonly name: string | null;
  /** Where it stands. */
  readonly status: AgentRequestStanding;
}

const STANDINGS: Readonly<Record<AgentClientState, AgentRequestStanding>> = {
  PENDING: 'waiting',
  APPROVED: 'approved',
  SUSPENDED: 'suspended',
  REMOVED: 'removed',
};

/**
 * Describes a stored program to a person who wants to connect it.
 *
 * @param client - The program.
 * @returns Its public id, host, name and standing.
 */
export function viewOfClient(client: AgentClient): AgentRequestView {
  return {
    clientId: client.clientId,
    host: client.idPage?.host ?? null,
    name: client.isUnread() ? null : client.name,
    status: STANDINGS[client.state],
  };
}

/** What telling a program's standing reads. */
export interface GetAgentRequestStatusDependencies {
  /** Registered clients. */
  readonly clients: Pick<AgentClientRepository, 'findByClientId'>;
  /** The instance mode. */
  readonly settings: InstanceAgentSettings;
}

/** Tells a person where the program they want to connect stands. It stores nothing and reads no page. */
export class GetAgentRequestStatusUseCase {
  /**
   * @param deps - Clients and the instance mode.
   */
  constructor(private readonly deps: GetAgentRequestStatusDependencies) {}

  /**
   * Looks the program up.
   *
   * @param clientId - The `client_id` as the program sent it.
   * @returns The program's standing, a refusal while agents are off, or `invalid_client` for an id that is neither
   *   known nor an acceptable ID-page address.
   * @throws {Error} Only on a storage failure.
   */
  async execute(clientId: string): Promise<Result<AgentRequestView, AgentOAuthError | AgentRefusedError>> {
    const off = await refuseWhileAgentsOff(this.deps.settings);
    if (off !== null) return { success: false, error: off };
    const known = await this.deps.clients.findByClientId(clientId);
    if (known !== null) return { success: true, value: viewOfClient(known) };
    const page = ClientIdPage.parse(clientId);
    if (page === null) return { success: false, error: new AgentOAuthError('invalid_client', 'The client is unknown.') };
    return { success: true, value: { clientId: page.value, host: page.host, name: null, status: 'unknown' } };
  }
}
