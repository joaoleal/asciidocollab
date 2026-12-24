/**
 * Project agent policy, project agents and instance agent administration API client: what the project
 * header and the AI agents sections read and change.
 */
import type {
  ActiveProjectAgentsDto,
  AgentClientDto,
  AgentClientPageDto,
  ApproveAgentClientInput,
  ConnectableAgentDto,
  InstanceAgentSettingsDto,
  ProjectAgentDto,
  ProjectAgentPolicyDto,
  RemoveAgentClientInput,
  UpdateInstanceAgentSettingsInput,
  UpdateProjectAgentPolicyInput,
} from '@asciidocollab/shared';
import type { AgentClientState } from '@asciidocollab/primitives';
import { apiRequest } from '@/lib/api/transport';

/** One page of a project's connected agents. */
export interface ProjectAgentPage {
  /** The agents on the page. */
  data: ProjectAgentDto[];
  /** How many match across all pages. */
  total: number;
  /** Cursor of the next page, or null on the last. */
  nextCursor: string | null;
}

/** Filters of a project's connected agents list. */
export interface ProjectAgentFilters {
  /** Part of the agent's or its member's name. */
  query: string;
  /** A grant state, or empty for all. */
  state: '' | 'ACTIVE' | 'PAUSED';
}

/** What an administrator gives to add a program by hand. */
export interface NewAgentClient {
  /** The name people see when they connect it. */
  name: string;
  /** Where the program may receive access. */
  redirectUris: string[];
  /** Whether it runs where it can keep a secret. */
  confidential: boolean;
}

/** A program added by hand, with the secret the server shows only this once. */
export interface AddedAgentClient {
  /** The program as listed, still waiting for approval. */
  client: AgentClientDto;
  /** Its secret, or null for a program that keeps none. */
  clientSecret: string | null;
}

/** Calls behind the project's AI agents section, the policy chip and the instance AI agents page. */
export const agentPolicyApi = {
  /**
   * Reads a project's agent policy, which every member may.
   *
   * @param projectId - Whose policy is read.
   * @returns The policy with whether a git repository is connected.
   */
  async policy(projectId: string): Promise<ProjectAgentPolicyDto> {
    return apiRequest(`/projects/${encodeURIComponent(projectId)}/agent-policy`);
  },

  /**
   * Lists the agents an owner may let connect to a project; only an owner may.
   *
   * @param projectId - The project the owner chooses for.
   * @returns Every agent an administrator approved, by name.
   */
  async connectableAgents(projectId: string): Promise<ConnectableAgentDto[]> {
    const { clients } = await apiRequest<{ clients: ConnectableAgentDto[] }>(`/projects/${encodeURIComponent(projectId)}/agent-policy/clients`);
    return clients;
  },

  /**
   * Changes some of a project's policy; only an owner may.
   *
   * @param projectId - Whose policy changes.
   * @param change - The choices changed.
   * @returns The policy now in force.
   */
  async updatePolicy(projectId: string, change: UpdateProjectAgentPolicyInput): Promise<ProjectAgentPolicyDto> {
    return apiRequest(`/projects/${encodeURIComponent(projectId)}/agent-policy`, { method: 'PUT', body: JSON.stringify(change) });
  },

  /**
   * Lists one page of the agents connected to a project.
   *
   * @param projectId - Whose connected agents are listed.
   * @param filters - Search and state.
   * @param cursor - The next-page cursor, or null.
   * @returns The page; each row says what the viewer may do with it.
   */
  async projectAgents(projectId: string, filters: ProjectAgentFilters, cursor: string | null): Promise<ProjectAgentPage> {
    const parameters = new URLSearchParams();
    if (filters.query !== '') parameters.set('q', filters.query);
    if (filters.state !== '') parameters.set('state', filters.state);
    if (cursor !== null) parameters.set('cursor', cursor);
    return apiRequest(`/projects/${encodeURIComponent(projectId)}/agents?${parameters.toString()}`);
  },

  /**
   * Lists the agents active in a project now, which every member may.
   *
   * @param projectId - Whose active agents are listed.
   * @returns The agents with their member, activity and files, and whether the list is complete.
   */
  async activeAgents(projectId: string): Promise<ActiveProjectAgentsDto> {
    return apiRequest(`/projects/${encodeURIComponent(projectId)}/agents?active=true`);
  },

  /**
   * Disconnects one agent from a project; its other projects stay.
   *
   * @param projectId - The project the agent leaves.
   * @param grantId - The agent's grant.
   * @returns Once disconnected.
   */
  async disconnect(projectId: string, grantId: string): Promise<{ ok: true }> {
    return apiRequest(`/projects/${encodeURIComponent(projectId)}/agents/${encodeURIComponent(grantId)}`, { method: 'DELETE' });
  },

  /**
   * Reads the instance agent settings; administrators only.
   *
   * @returns The mode, self-registration switch and limits.
   */
  async instanceSettings(): Promise<InstanceAgentSettingsDto> {
    return apiRequest('/admin/agents/settings');
  },

  /**
   * Changes some of the instance agent settings; administrators only.
   *
   * @param change - The settings changed.
   * @returns The settings now in force.
   */
  async updateInstanceSettings(change: UpdateInstanceAgentSettingsInput): Promise<InstanceAgentSettingsDto> {
    return apiRequest('/admin/agents/settings', { method: 'PATCH', body: JSON.stringify(change) });
  },

  /**
   * Lists one page of the programs, the ones waiting for approval first.
   *
   * @param query - Part of a program's name.
   * @param state - Only programs in this state, or empty for any.
   * @param cursor - The next-page cursor, or null.
   * @returns The page.
   */
  async clients(query: string, state: AgentClientState | '', cursor: string | null): Promise<AgentClientPageDto> {
    const parameters = new URLSearchParams();
    if (query !== '') parameters.set('q', query);
    if (state !== '') parameters.set('state', state);
    if (cursor !== null) parameters.set('cursor', cursor);
    return apiRequest(`/admin/agents/clients?${parameters.toString()}`);
  },

  /**
   * Counts the programs waiting for an administrator, whatever the list is searching for.
   *
   * @returns How many wait.
   */
  async pendingClientCount(): Promise<number> {
    const page = await apiRequest<AgentClientPageDto>('/admin/agents/clients?state=PENDING&limit=1');
    return page.total;
  },

  /**
   * Adds a program by hand; it waits for approval like any other.
   *
   * @param client - Its name, return addresses and whether it keeps a secret.
   * @returns The program and its secret, if it has one.
   */
  async addClient(client: NewAgentClient): Promise<AddedAgentClient> {
    return apiRequest('/admin/agents/clients', { method: 'POST', body: JSON.stringify(client) });
  },

  /**
   * Has the server read a program's ID page and store what it says, or suspends a program.
   *
   * @param id - The program's internal id.
   * @param action - What to do.
   * @returns The program as changed.
   */
  async changeClient(id: string, action: 'review' | 'suspend'): Promise<{ client: AgentClientDto }> {
    return apiRequest(`/admin/agents/clients/${encodeURIComponent(id)}/${action}`, { method: 'POST' });
  },

  /**
   * Approves a program exactly as shown; refused when it changed since.
   *
   * @param client - The program as shown.
   * @returns The program as approved.
   */
  async approveClient(client: Pick<AgentClientDto, 'id' | 'updatedAt'>): Promise<{ client: AgentClientDto }> {
    const shown: ApproveAgentClientInput = { updatedAt: client.updatedAt };
    return apiRequest(`/admin/agents/clients/${encodeURIComponent(client.id)}/approve`, { method: 'POST', body: JSON.stringify(shown) });
  },

  /**
   * Lets a suspended program back exactly as shown; refused when it changed since.
   *
   * @param client - The program as shown.
   * @returns The program as reinstated.
   */
  async reinstateClient(client: Pick<AgentClientDto, 'id' | 'updatedAt'>): Promise<{ client: AgentClientDto }> {
    const shown: ApproveAgentClientInput = { updatedAt: client.updatedAt };
    return apiRequest(`/admin/agents/clients/${encodeURIComponent(client.id)}/reinstate`, { method: 'POST', body: JSON.stringify(shown) });
  },

  /**
   * Removes a program and ends its connections, refused when it changed since it was shown.
   *
   * @param client - The program as shown, with its number of connections.
   * @returns The program as removed.
   */
  async removeClient(client: Pick<AgentClientDto, 'id' | 'updatedAt' | 'grantCount'>): Promise<{ client: AgentClientDto }> {
    const shown: RemoveAgentClientInput = { updatedAt: client.updatedAt, grantCount: client.grantCount };
    return apiRequest(`/admin/agents/clients/${encodeURIComponent(client.id)}/remove`, { method: 'POST', body: JSON.stringify(shown) });
  },
};
