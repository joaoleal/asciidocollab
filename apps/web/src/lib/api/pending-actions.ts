/** Pending actions API client: deciding what agents ask approval for. */
import type { PendingActionDecisionDto, ReauthenticatedDto } from '@asciidocollab/shared';
import { apiRequest } from '@/lib/api/transport';

async function decide(projectId: string, actionId: string, decision: 'approve' | 'reject'): Promise<PendingActionDecisionDto> {
  return apiRequest(`/projects/${encodeURIComponent(projectId)}/pending-actions/${encodeURIComponent(actionId)}/${decision}`, { method: 'POST' });
}

/** Calls behind the approve and reject buttons of an agent's request. */
export const pendingActionsApi = {
  /**
   * Approves a request, which runs it at once.
   *
   * @param projectId - The project it changes.
   * @param actionId - The request.
   * @returns Whether the change was made, and why not.
   */
  async approve(projectId: string, actionId: string): Promise<PendingActionDecisionDto> {
    return decide(projectId, actionId, 'approve');
  },

  /**
   * Turns a request down; nothing changes.
   *
   * @param projectId - The project it would change.
   * @param actionId - The request.
   * @returns The rejection.
   */
  async reject(projectId: string, actionId: string): Promise<PendingActionDecisionDto> {
    return decide(projectId, actionId, 'reject');
  },

  /**
   * Enters the signed-in person's password again, which a push approval needs within the last minutes.
   * Wrong guesses count toward the sign-in lockout, which ends the session.
   *
   * @param password - The password as typed.
   * @returns When the password was accepted.
   */
  async reauthenticate(password: string): Promise<ReauthenticatedDto> {
    return apiRequest('/auth/reauthenticate', { method: 'POST', body: JSON.stringify({ password }) });
  },
};
