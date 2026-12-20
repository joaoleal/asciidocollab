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

/** Calls behind the consent and device pages. */
export const agentsApi = {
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
