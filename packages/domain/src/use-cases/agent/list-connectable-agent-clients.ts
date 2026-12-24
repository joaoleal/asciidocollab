import type { AgentClientIdentity } from '@asciidocollab/primitives';
import type { AgentClientRepository } from '../../ports/agent/agent-client.repository';
import type { InstanceAgentSettings } from '../../services/instance-agent-settings';

/** A program a person may connect now. */
export interface ConnectableAgentClient {
  /** What the program sends, or the person puts in its settings, as `client_id`. */
  readonly clientId: string;
  /** Name people see. */
  readonly name: string;
  /** Whether the program's own ID page vouches for it. */
  readonly identity: AgentClientIdentity;
}

/** What the page that starts a connection shows. */
export interface ConnectableAgentClients {
  /** Whether agents are on for the instance. */
  readonly enabled: boolean;
  /** Every approved program, by name. */
  readonly clients: readonly ConnectableAgentClient[];
}

/** Lists the programs an administrator allows, for a person about to connect one. */
export class ListConnectableAgentClientsUseCase {
  /**
   * @param clients - Registered clients.
   * @param settings - The instance mode.
   */
  constructor(
    private readonly clients: AgentClientRepository,
    private readonly settings: Pick<InstanceAgentSettings, 'mode'>,
  ) {}

  /**
   * Reads the list.
   *
   * @returns Whether agents are on, and the approved programs.
   * @throws {Error} Only on a storage failure.
   */
  async execute(): Promise<ConnectableAgentClients> {
    const all = await this.clients.listAll();
    const clients = all
      .filter((client) => client.isUsable())
      .map(({ clientId, name, identity }) => ({ clientId, name, identity }))
      .toSorted((a, b) => a.name.localeCompare(b.name) || a.clientId.localeCompare(b.clientId));
    return { enabled: (await this.settings.mode()) !== 'off', clients };
  }
}
