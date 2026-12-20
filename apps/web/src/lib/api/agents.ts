/**
 * Agent consent and device-code API client: what a consent request asks for, the projects the user may
 * choose, the decision, and the device-code check.
 */
import { apiRequest } from '@/lib/api/transport';

/** What a consent request asks for, as the consent page shows it. */
export interface ConsentRequestDetails {
  /** `authorize` for a browser redirect flow, `device` for a device code. */
  kind: 'authorize' | 'device';
  /** The agent's registered name and its approval state. */
  agent: { name: string; state: string };
  /** The account the agent would act for. */
  account: { displayName: string; email: string };
  /** The scopes requested. */
  scopes: string[];
  /** The projects requested; empty when the user chooses. */
  projects: string[];
  /** The path patterns requested; empty for whole projects. */
  paths: string[];
  /** The latest expiry the user may choose, ISO 8601. */
  latestExpiry: string;
  /** Whether the tokens are for the agent interface or the MCP server. */
  audience: string;
}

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
  /** When the grant ends, ISO 8601. */
  expiresAt: string;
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
  /** A grant state, or empty for all. */
  state: '' | 'ACTIVE' | 'PAUSED' | 'REVOKED';
  /** A project policy mode, or empty for any. */
  policy: string;
}

/** Calls behind the consent and device pages and the Connected agents section. */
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
    if (filters.state !== '') parameters.set('state', filters.state);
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
  async changeGrant(grantId: string, action: 'pause' | 'resume' | 'revoke'): Promise<{ data: Omit<OwnAgentGrant, 'agentName' | 'projectCount' | 'editsToday'> }> {
    return apiRequest(`/auth/me/agents/${encodeURIComponent(grantId)}/${action}`, { method: 'POST' });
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
   * Reads what a consent request asks for.
   *
   * @param requestId - The id the page carries.
   * @returns The request's details.
   */
  async consentRequest(requestId: string): Promise<ConsentRequestDetails> {
    const response = await apiRequest<{ data: ConsentRequestDetails }>(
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

  /**
   * Checks a device code typed by the user.
   *
   * @param userCode - The code as typed.
   * @returns The consent request the code opened.
   */
  async verifyDeviceCode(userCode: string): Promise<{ requestId: string }> {
    return apiRequest('/oauth/device/verify', { method: 'POST', body: JSON.stringify({ userCode }) });
  },
};
