/**
 * Project agent policy, project agents and instance agent administration API client: what the project
 * header and the AI agents sections read and change.
 */
import type {
  ActiveProjectAgentsDto,
  ConnectableAgentDto,
  InstanceAgentSettingsDto,
  ProjectAgentDto,
  ProjectAgentPolicyDto,
  UpdateInstanceAgentSettingsInput,
  UpdateProjectAgentPolicyInput,
} from '@asciidocollab/shared';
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

/** One registered agent client as the administration page lists it. */
export interface AdminAgentClient {
  /** Internal id, used in the routes. */
  id: string;
  /** The OAuth client id the agent presents. */
  clientId: string;
  /** The agent's name. */
  name: string;
  /** `PENDING`, `APPROVED` or `SUSPENDED`. */
  state: string;
  /** Where the authorization code flow may send the browser back. */
  redirectUris: string[];
  /** The OAuth flows it may use. */
  grantTypes: string[];
  /** Whether it holds a secret. */
  confidential: boolean;
  /** Whether an administrator or the client itself registered it. */
  createdVia: string;
  /** ISO creation time. */
  createdAt: string;
  /** ISO time of its last change; sent back with remove. */
  updatedAt: string;
  /** Its grants that are not revoked; sent back with remove. */
  grantCount?: number;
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
   * Lists one page of the registered agent clients.
   *
   * @param query - Part of a client's name.
   * @param cursor - The next-page cursor, or null.
   * @returns The page.
   */
  async clients(query: string, cursor: string | null): Promise<{ items: AdminAgentClient[]; nextCursor: string | null }> {
    const parameters = new URLSearchParams();
    if (query !== '') parameters.set('q', query);
    if (cursor !== null) parameters.set('cursor', cursor);
    return apiRequest(`/admin/agents/clients?${parameters.toString()}`);
  },

  /**
   * Approves, or suspends, a client.
   *
   * @param id - The client's internal id.
   * @param action - What to do.
   * @returns The client as changed.
   */
  async changeClient(id: string, action: 'approve' | 'suspend'): Promise<{ client: AdminAgentClient }> {
    return apiRequest(`/admin/agents/clients/${encodeURIComponent(id)}/${action}`, { method: 'POST' });
  },

  /**
   * Removes a client and revokes its grants, refused when it changed since it was shown.
   *
   * @param client - The client as shown, with its grant count.
   * @returns The client as removed.
   */
  async removeClient(client: { id: string; updatedAt: string; grantCount: number }): Promise<{ client: AdminAgentClient }> {
    return apiRequest(`/admin/agents/clients/${encodeURIComponent(client.id)}/remove`, {
      method: 'POST',
      body: JSON.stringify({ updatedAt: client.updatedAt, grantCount: client.grantCount }),
    });
  },
};
