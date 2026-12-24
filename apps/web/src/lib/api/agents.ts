/**
 * Connected agents API client: the user's grants, the programs that may be connected, what a consent request
 * asks for, the projects the user may choose, and the decision.
 */
import type {
  AgentActivityPageDto,
  AgentConsentDto,
  AgentRequestDto,
  AgentWaitingItemsDto,
  ChangeAgentAccessInput,
  ConnectAgentDto,
  DeclineAllForAgentBody,
  DeclineAllForAgentResultDto,
  RequestAgentClientInput,
} from '@asciidocollab/shared';
import { apiRequest } from '@/lib/api/transport';

/** One project on the consent page's picker. */
export interface ConsentableProject {
  /** Project id. */
  id: string;
  /** Project name. */
  name: string;
  /** The user's role in it. */
  role: string;
  /** The owner's agent policy mode. */
  policyMode: string;
  /** Null when it can be chosen; otherwise why it cannot. */
  unavailable: 'project_policy' | 'client_not_allowed' | null;
}

/** One page of the picker. */
export interface ConsentableProjectPage {
  /** The projects on the page. */
  data: ConsentableProject[];
  /** How many projects match across all pages. */
  total: number;
  /** Cursor of the next page, or null on the last. */
  nextCursor: string | null;
}

/** The user's answer on the consent page. */
export interface ConsentDecision {
  /** The consent request decided. */
  requestId: string;
  /** Allow or deny. */
  approve: boolean;
  /** The scopes allowed. */
  scopes: string[];
  /** The projects allowed. */
  projects: string[];
  /** The path patterns allowed; empty for whole projects. */
  paths: string[];
  /** When the grant ends, ISO 8601; sent only with an approval, since a denial grants nothing. */
  expiresAt?: string;
  /** Whether editors of the chosen projects may send the agent requests. */
  allowRequestsFromEditors: boolean;
}

/** One of the user's agent grants as the Connected agents section lists it. */
export interface OwnAgentGrant {
  /** Grant id. */
  id: string;
  /** The agent's name. */
  agentName: string;
  /** `ACTIVE`, `PAUSED` or `REVOKED`. */
  state: 'ACTIVE' | 'PAUSED' | 'REVOKED';
  /** `USER` or `QUOTA` while paused. */
  pauseReason: string | null;
  /** The scopes granted. */
  scopes: string[];
  /** The path patterns; empty for whole projects. */
  pathPatterns: string[];
  /** When the grant ends, ISO 8601. */
  expiresAt: string;
  /** When the agent last used it, ISO 8601. */
  lastUsedAt: string;
  /** Whether other editors may send the agent requests. */
  allowRequestsFromEditors: boolean;
  /** Its last change, ISO 8601; sent back with revoke all. */
  updatedAt: string;
  /** Its limits: edits a day, and suggestions waiting in one project and sent in one proposal. */
  quotas: { editsPerDay: number; openSuggestionsPerProject: number; suggestionsPerProposal: number };
  /** How many projects it still covers. */
  projectCount: number;
  /** Edits made today, UTC. */
  editsToday: number;
}

/** One page of the user's grants. */
export interface OwnAgentGrantPage {
  /** The grants. */
  data: OwnAgentGrant[];
  /** How many match across all pages. */
  total: number;
  /** Cursor of the next page, or null. */
  nextCursor: string | null;
  /** How many match the search and policy: still connected, and revoked. */
  counts: { connected: number; revoked: number };
}

/** One project of a grant. */
export interface OwnGrantProject {
  /** Project id. */
  id: string;
  /** Project name. */
  name: string;
  /** When it left the grant, or null while covered. */
  removedAt: string | null;
}

/** Which of a grant's projects to list. */
export type GrantProjectCoverage = 'all' | 'covered' | 'removed';

/** Filters of the Connected agents list. */
export interface OwnAgentGrantFilters {
  /** Part of the agent's name. */
  query: string;
  /** Those that still have access, paused ones included, or those revoked. */
  state: 'CONNECTED' | 'REVOKED';
  /** A project policy mode, or empty for any. */
  policy: string;
}

/** A grant as the server answers a change of it. */
export type ChangedGrant = Omit<OwnAgentGrant, 'agentName' | 'projectCount' | 'editsToday'>;

/** Calls behind the consent and connect pages and the Connected agents section. */
export const agentsApi = {
  /**
   * Lists one page of the user's grants.
   *
   * @param filters - Search and filters.
   * @param cursor - The next-page cursor, or null.
   * @returns The page.
   */
  async listGrants(filters: OwnAgentGrantFilters, cursor: string | null): Promise<OwnAgentGrantPage> {
    const parameters = new URLSearchParams();
    if (filters.query !== '') parameters.set('q', filters.query);
    parameters.set('state', filters.state);
    if (filters.policy !== '') parameters.set('policy', filters.policy);
    if (cursor !== null) parameters.set('cursor', cursor);
    return apiRequest(`/auth/me/agents?${parameters.toString()}`);
  },

  /**
   * Lists one page of a grant's projects.
   *
   * @param grantId - Which of the user's grants to list the projects of.
   * @param query - Part of a project name.
   * @param coverage - Every project, those still covered, or those that left the grant.
   * @param cursor - The next-page cursor, or null.
   * @returns The page.
   */
  async grantProjects(
    grantId: string,
    query: string,
    coverage: GrantProjectCoverage,
    cursor: string | null,
  ): Promise<{ data: OwnGrantProject[]; total: number; nextCursor: string | null }> {
    const parameters = new URLSearchParams();
    if (query !== '') parameters.set('q', query);
    parameters.set('coverage', coverage);
    if (cursor !== null) parameters.set('cursor', cursor);
    return apiRequest(`/auth/me/agents/${encodeURIComponent(grantId)}/projects?${parameters.toString()}`);
  },

  /**
   * Pauses, resumes or revokes one grant.
   *
   * @param grantId - Which of the user's grants to change.
   * @param action - What to do.
   * @returns The grant as changed.
   */
  async changeGrant(grantId: string, action: 'pause' | 'resume' | 'revoke'): Promise<{ data: ChangedGrant }> {
    return apiRequest(`/auth/me/agents/${encodeURIComponent(grantId)}/${action}`, { method: 'POST' });
  },

  /**
   * Lists one page of the projects one of the user's agents may be given, those it has among them.
   *
   * @param grantId - One of the user's grants.
   * @param query - Part of a project name.
   * @param policy - `allowing` for choosable projects only, `all` to also show the others.
   * @param cursor - The next-page cursor, or null for the first page.
   * @returns The page, with the latest end the access may be given.
   */
  async availableProjects(
    grantId: string,
    query: string,
    policy: 'allowing' | 'all',
    cursor: string | null,
  ): Promise<ConsentableProjectPage & { latestExpiry: string }> {
    const parameters = new URLSearchParams({ q: query, policy });
    if (cursor !== null) parameters.set('cursor', cursor);
    return apiRequest(`/auth/me/agents/${encodeURIComponent(grantId)}/available-projects?${parameters.toString()}`);
  },

  /**
   * Gives one agent access and takes some away; the server asks for the password again before it gives any.
   *
   * @param grantId - Which of the user's grants to change.
   * @param change - What is added and removed; members not given stay.
   * @returns The grant as changed.
   */
  async changeAccess(grantId: string, change: ChangeAgentAccessInput): Promise<{ data: ChangedGrant }> {
    return apiRequest(`/auth/me/agents/${encodeURIComponent(grantId)}`, { method: 'PATCH', body: JSON.stringify(change) });
  },

  /**
   * Allows or refuses requests from other editors to one of the user's agents.
   *
   * @param grantId - Which of the user's grants.
   * @param allowed - Whether other editors of its projects may ask it for work.
   * @returns The grant as changed.
   */
  async setEditorRequests(grantId: string, allowed: boolean): Promise<{ data: ChangedGrant }> {
    return apiRequest(`/auth/me/agents/${encodeURIComponent(grantId)}/editor-requests`, { method: 'PUT', body: JSON.stringify({ allowed }) });
  },

  /**
   * Lists one page of what an agent did, with what it is doing now on the first page.
   *
   * @param grantId - One of the user's grants.
   * @param show - Everything recorded, or only what changed something or was decided.
   * @param cursor - The next-page cursor, or null.
   * @returns The page.
   */
  async activity(grantId: string, show: 'changes' | 'all', cursor: string | null): Promise<AgentActivityPageDto> {
    const query = new URLSearchParams(cursor === null ? { show } : { show, cursor });
    return apiRequest(`/auth/me/agents/${encodeURIComponent(grantId)}/activity?${query.toString()}`);
  },

  /**
   * Lists everything an agent has waiting for a decision, with versions.
   *
   * @param grantId - The agent.
   * @param projectId - The project whose review list the person is in, or null for all of their own.
   * @returns The complete list.
   */
  async waitingItems(grantId: string, projectId: string | null): Promise<AgentWaitingItemsDto> {
    const suffix = projectId === null ? '' : `?${new URLSearchParams({ projectId }).toString()}`;
    return apiRequest(`/auth/me/agents/${encodeURIComponent(grantId)}/waiting${suffix}`);
  },

  /**
   * Declines everything an agent proposed; refused as a whole when the list is not the current one.
   *
   * @param grantId - The agent.
   * @param shown - Every item as shown, and the project looked at.
   * @returns How much was declined.
   */
  async declineAll(grantId: string, shown: DeclineAllForAgentBody): Promise<DeclineAllForAgentResultDto> {
    return apiRequest(`/auth/me/agents/${encodeURIComponent(grantId)}/decline-all`, { method: 'POST', body: JSON.stringify(shown) });
  },

  /**
   * Revokes every grant, refused by the server when the list shown is not the current one.
   *
   * @param shown - Every live grant as shown.
   * @returns How many were revoked.
   */
  async revokeAll(shown: { id: string; updatedAt: string }[]): Promise<{ data: { revoked: number } }> {
    return apiRequest('/auth/me/agents/revoke-all', { method: 'POST', body: JSON.stringify({ grants: shown }) });
  },

  /**
   * Reads what a person needs to connect a program.
   *
   * @returns Whether agents are on, the server's address and the approved programs.
   */
  async connectOptions(): Promise<ConnectAgentDto> {
    return apiRequest('/auth/me/agents/connect');
  },

  /**
   * Looks up where a program stands that could not connect; it asks nobody for anything.
   *
   * @param clientId - What the program sent as its `client_id`.
   * @returns The program and its standing.
   */
  async programRequest(clientId: string): Promise<AgentRequestDto> {
    const response = await apiRequest<{ data: AgentRequestDto }>(`/auth/me/agent-request?${new URLSearchParams({ clientId }).toString()}`);
    return response.data;
  },

  /**
   * Asks the administrators to allow a program.
   *
   * @param clientId - The address of its ID page.
   * @returns The program and its standing after the request.
   */
  async requestProgram(clientId: string): Promise<AgentRequestDto> {
    const body: RequestAgentClientInput = { clientId };
    const response = await apiRequest<{ data: AgentRequestDto }>('/auth/me/agent-request', { method: 'POST', body: JSON.stringify(body) });
    return response.data;
  },

  /**
   * Reads what a consent request asks for.
   *
   * @param requestId - The id the page carries.
   * @returns The request's details.
   */
  async consentRequest(requestId: string): Promise<AgentConsentDto> {
    const response = await apiRequest<{ data: AgentConsentDto }>(
      `/auth/me/agent-consent?${new URLSearchParams({ requestId }).toString()}`,
    );
    return response.data;
  },

  /**
   * Lists one page of the projects the user may choose.
   *
   * @param requestId - The consent request.
   * @param query - Part of a project name.
   * @param policy - `allowing` for choosable projects only, `all` to also show the others.
   * @param cursor - The next-page cursor, or null for the first page.
   * @returns The page.
   */
  async consentableProjects(
    requestId: string,
    query: string,
    policy: 'allowing' | 'all',
    cursor: string | null,
  ): Promise<ConsentableProjectPage> {
    const parameters = new URLSearchParams({ requestId, q: query, policy });
    if (cursor !== null) parameters.set('cursor', cursor);
    return apiRequest(`/auth/me/agent-consent/projects?${parameters.toString()}`);
  },

  /**
   * Records the decision.
   *
   * @param decision - The user's answer.
   * @returns Where the page must send the browser next.
   */
  async decide(decision: ConsentDecision): Promise<{ redirectTo: string }> {
    return apiRequest('/oauth/authorize/decision', { method: 'POST', body: JSON.stringify(decision) });
  },
};
