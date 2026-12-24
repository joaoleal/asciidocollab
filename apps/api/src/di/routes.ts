import type { FastifyInstance } from 'fastify';
import { requireAuth } from '../plugins/require-auth';
import { requireEmailVerified } from '../plugins/require-email-verified';
import { healthRoute } from '../routes/health';
import { loginRoute } from '../routes/auth/login';
import { registerRoute } from '../routes/auth/register';
import { logoutRoute } from '../routes/auth/logout';
import { reauthenticateRoute } from '../routes/auth/reauthenticate';
import { meRoute } from '../routes/auth/me';
import { passwordChangeRoute } from '../routes/auth/password/change';
import { profileUpdateRoute } from '../routes/auth/me/profile';
import { emailChangeRequestRoute } from '../routes/auth/email/change-request';
import { emailConfirmRoute } from '../routes/auth/email/confirm';
import { passwordResetRequestRoute } from '../routes/auth/password/reset-request';
import { passwordResetRoute } from '../routes/auth/password/reset';
import { projectRoutes } from '../routes/projects';
import { memberRoutes } from '../routes/projects/members';
import { usersSearchRoute } from '../routes/projects/users-search';
import { setupStatusRoute } from '../routes/auth/setup-status';
import { sessionStatusRoute } from '../routes/auth/session-status';
import { acceptInviteRoute } from '../routes/auth/accept-invite';
import { usersInviteRoute } from '../routes/admin/users-invite';
import { usersRoute } from '../routes/admin/users';
import { usersAdminStatusRoute } from '../routes/admin/users-admin-status';
import { usersRemoveRoute } from '../routes/admin/users-remove';
import { adminAgentsRoute } from '../routes/admin/agents';
import { projectAgentPolicyRoutes } from '../routes/projects/agent-policy';
import { projectAgentsRoutes } from '../routes/projects/agents';
import { agentChangeRoutes } from '../routes/projects/agent-changes';
import { pendingActionRoutes } from '../routes/projects/pending-actions';
import { reviewQueueRoutes, suggestionRoutes } from '../routes/projects/suggestions';
import { notificationRoutes } from '../routes/auth/me/notifications';
import { projectAgentEventsRoutes } from '../routes/auth/me/project-agent-events';
import { oauthRoutes, oauthDecisionRoute } from '../routes/oauth';
import { agentV1Routes } from '../routes/agent/v1';
import { agentExchangeRoute } from '../routes/internal/agent-exchange';
import { agentConnectRoute } from '../routes/auth/me/agent-connect';
import { agentRequestRoutes } from '../routes/auth/me/agent-request';
import { agentConsentRoutes } from '../routes/auth/me/agent-consent';
import { ownAgentsRoutes } from '../routes/auth/me/agents';
import { agentWaitingItemsRoutes } from '../routes/auth/me/agent-waiting-items';
import { verifyEmailRoute } from '../routes/auth/verify-email';
import { resendVerificationRoute } from '../routes/auth/resend-verification';
import { openRegistrationStatusRoute } from '../routes/auth/open-registration-status';
import { adminSettingsRoute } from '../routes/admin/settings';
import { accessDeniedRoute } from '../routes/admin/access-denied';
import { auditLogsRoute } from '../routes/admin/audit-logs';
import { failedSignInsRoute } from '../routes/admin/failed-sign-ins';
import { projectDownloadRoute } from '../routes/projects/download';
import { fileDownloadRoute } from '../routes/projects/file-download';
import { fileContentRoutes } from '../routes/projects/file-content';
import { fileTreeRoutes } from '../routes/projects/file-tree';
import { projectMainFileRoutes } from '../routes/projects/main-file';
import { renderConfigRoutes } from '../routes/projects/render-config';
import { gitOperationStatusRoutes } from '../routes/projects/git/operation-status';
import { gitActiveOperationRoutes } from '../routes/projects/git/active-operation';
import { gitStatusRoutes } from '../routes/projects/git/status';
import { gitInitializeRoutes } from '../routes/projects/git/initialize';
import { gitConnectRoutes } from '../routes/projects/git/connect';
import { gitOAuthStartRoutes } from '../routes/projects/git/oauth-start';
import { gitDisconnectRoutes } from '../routes/projects/git/disconnect';
import { gitCredentialRoutes } from '../routes/projects/git/credential';
import { gitReattachRoutes } from '../routes/projects/git/reattach';
import { gitBehindAheadRoutes } from '../routes/projects/git/behind-ahead';
import { gitTreeStatusRoutes } from '../routes/projects/git/tree-status';
import { gitStageRoutes } from '../routes/projects/git/stage';
import { gitUnstageRoutes } from '../routes/projects/git/unstage';
import { gitCommitRoutes } from '../routes/projects/git/commit';
import { gitDiscardRoutes } from '../routes/projects/git/discard';
import { gitAmendRoutes } from '../routes/projects/git/amend';
import { gitPushRoutes } from '../routes/projects/git/push';
import { gitFetchRoutes } from '../routes/projects/git/fetch';
import { gitPullRoutes } from '../routes/projects/git/pull';
import { gitBranchesRoutes } from '../routes/projects/git/branches';
import { gitCheckoutRoutes } from '../routes/projects/git/checkout';
import { gitConflictsRoutes } from '../routes/projects/git/conflicts';
import { gitPullCompleteRoutes } from '../routes/projects/git/pull-complete';
import { gitUndoPullRoutes } from '../routes/projects/git/undo-pull';
import { gitHistoryRoutes } from '../routes/projects/git/history';
import { gitDiffRoutes } from '../routes/projects/git/diff';
import { gitBlameRoutes } from '../routes/projects/git/blame';
import { gitFileDiffRoutes } from '../routes/projects/git/file-diff';
import { gitPreviewPullRoutes } from '../routes/projects/git/preview-pull';
import { gitPreviewPushRoutes } from '../routes/projects/git/preview-push';
import { cloneRoutes } from '../routes/projects/clone';
import { gitImportRoutes } from '../routes/git/import';
import { gitRemoteBranchesRoutes } from '../routes/git/remote-branches';
import { gitOAuthCallbackRoutes } from '../routes/git/oauth-callback';
import { gitOAuthProvidersRoutes } from '../routes/git/oauth-providers';
import { gitProvidersRoutes } from '../routes/git/providers';
import { gitWebhookRoutes } from '../routes/git/webhooks';
import { gitLiveUpdatesRoutes } from '../routes/projects/git/live-updates';
import { gitConnectionRoutes } from '../routes/projects/git/connection';
import { dictionaryRoutes } from '../routes/grammar/dictionary';
import { ignoredLintsRoutes } from '../routes/grammar/ignored-lints';
import { pdfExtensionRoutes } from '../routes/projects/pdf-extensions';
import { projectRefactoringRoutes } from '../routes/projects/refactoring';
import { projectSearchRoutes } from '../routes/projects/search';
import { assetsRoutes } from '../routes/projects/assets';
import { eventsRoutes } from '../routes/projects/events';
import { reviewRoutes } from '../routes/review';
import { keybindingsRoutes } from '../routes/auth/me/keybindings';
import { editorPreferencesRoutes } from '../routes/auth/me/editor-preferences';

/**
 * Registers all application routes on a fully-built server instance in the exact
 * order and nesting (public, then authenticated, then email-verified) required
 * by the server bootstrap.
 *
 * @param app - The fully-built Fastify instance to register routes onto.
 */
export async function registerRoutes(app: FastifyInstance): Promise<void> {
  // Public routes — no auth required
  await app.register(healthRoute);
  await app.register(setupStatusRoute);
  await app.register(sessionStatusRoute);
  await app.register(emailConfirmRoute);

  // Public auth routes — protected by SameSite=Strict + Origin check (replaces old CSRF tokens)
  await app.register(loginRoute);
  await app.register(registerRoute);
  await app.register(logoutRoute);
  await app.register(passwordResetRequestRoute);
  await app.register(passwordResetRoute);
  await app.register(acceptInviteRoute);
  await app.register(verifyEmailRoute);
  await app.register(openRegistrationStatusRoute);

  // The guided-OAuth callback is PUBLIC by necessity, not by oversight: the provider bounces the
  // browser back here as a cross-site top-level navigation, which a SameSite=Strict session cookie
  // is withheld from — behind `requireAuth` the callback answered 401 and could never complete.
  // It authenticates from its own encrypted, expiring `state` blob and the cookie its start step left
  // in the browser instead, and the connect it performs is OWNER-re-checked downstream. See the
  // route's own docs.
  await app.register(gitOAuthCallbackRoutes);

  // Provider webhook deliveries are PUBLIC for the same reason: the caller is the provider, which
  // holds no session. Each delivery authenticates itself by its signature over the raw body, under the
  // per-repository secret the git-worker registered — see the route's own docs.
  await app.register(gitWebhookRoutes);

  // The authorization server's public endpoints: agents and their clients hold no session. The
  // token endpoint authenticates its client; `authorize` sends a person to sign in first.
  await app.register(oauthRoutes);

  // The MCP server's token exchange and the agent interface: outside the browser routes, so a session never
  // reaches them, and an unknown route to anyone without the MCP server's secret.
  await app.register(agentExchangeRoute);
  await app.register(agentV1Routes);

  // Protected routes — require authentication
  await app.register(async function protectedRoutes(scopedApp: FastifyInstance) {
    scopedApp.addHook('preHandler', requireAuth);

    // Resend-verification is accessible to authenticated but UNVERIFIED users —
    // exempting it from the email-verification gate avoids a circular dependency.
    await scopedApp.register(resendVerificationRoute);

    // All remaining protected routes additionally require a verified email address.
    await scopedApp.register(async function verifiedRoutes(innerApp: FastifyInstance) {
      innerApp.addHook('preHandler', requireEmailVerified);
      await innerApp.register(meRoute);
      await innerApp.register(passwordChangeRoute);
      await innerApp.register(reauthenticateRoute);
      await innerApp.register(profileUpdateRoute);
      await innerApp.register(emailChangeRequestRoute);
      await innerApp.register(projectRoutes);
      await innerApp.register(memberRoutes);
      await innerApp.register(fileContentRoutes);
      await innerApp.register(fileTreeRoutes);
      await innerApp.register(projectMainFileRoutes);
      await innerApp.register(renderConfigRoutes);
      await innerApp.register(gitOperationStatusRoutes);
      await innerApp.register(gitActiveOperationRoutes);
      await innerApp.register(gitStatusRoutes);
      await innerApp.register(gitInitializeRoutes);
      await innerApp.register(gitConnectRoutes);
      await innerApp.register(gitOAuthStartRoutes);
      await innerApp.register(gitDisconnectRoutes);
      await innerApp.register(gitCredentialRoutes);
      await innerApp.register(gitReattachRoutes);
      await innerApp.register(gitBehindAheadRoutes);
      await innerApp.register(gitLiveUpdatesRoutes);
      await innerApp.register(gitConnectionRoutes);
      await innerApp.register(gitTreeStatusRoutes);
      await innerApp.register(gitStageRoutes);
      await innerApp.register(gitUnstageRoutes);
      await innerApp.register(gitCommitRoutes);
      await innerApp.register(gitDiscardRoutes);
      await innerApp.register(gitAmendRoutes);
      await innerApp.register(gitPushRoutes);
      await innerApp.register(gitFetchRoutes);
      await innerApp.register(gitPullRoutes);
      await innerApp.register(gitBranchesRoutes);
      await innerApp.register(gitCheckoutRoutes);
      await innerApp.register(gitConflictsRoutes);
      await innerApp.register(gitPullCompleteRoutes);
      await innerApp.register(gitUndoPullRoutes);
      await innerApp.register(gitHistoryRoutes);
      await innerApp.register(gitDiffRoutes);
      await innerApp.register(gitBlameRoutes);
      await innerApp.register(gitFileDiffRoutes);
      await innerApp.register(gitPreviewPullRoutes);
      await innerApp.register(gitPreviewPushRoutes);
      await innerApp.register(cloneRoutes);
      await innerApp.register(gitImportRoutes);
      await innerApp.register(gitRemoteBranchesRoutes);
      await innerApp.register(gitOAuthProvidersRoutes);
      await innerApp.register(gitProvidersRoutes);
      await innerApp.register(dictionaryRoutes);
      await innerApp.register(ignoredLintsRoutes);
      await innerApp.register(pdfExtensionRoutes);
      await innerApp.register(projectRefactoringRoutes);
      await innerApp.register(projectSearchRoutes);
      await innerApp.register(assetsRoutes);
      await innerApp.register(eventsRoutes);
      await innerApp.register(reviewRoutes);
      await innerApp.register(keybindingsRoutes);
      await innerApp.register(editorPreferencesRoutes);
      await innerApp.register(usersSearchRoute);
      await innerApp.register(usersInviteRoute);
      await innerApp.register(usersRoute);
      await innerApp.register(usersAdminStatusRoute);
      await innerApp.register(usersRemoveRoute);
      await innerApp.register(adminSettingsRoute);
      await innerApp.register(accessDeniedRoute);
      await innerApp.register(auditLogsRoute);
      await innerApp.register(failedSignInsRoute);
      await innerApp.register(adminAgentsRoute);
      await innerApp.register(oauthDecisionRoute);
      await innerApp.register(agentConsentRoutes);
      await innerApp.register(agentConnectRoute);
      await innerApp.register(agentRequestRoutes);
      await innerApp.register(ownAgentsRoutes);
      await innerApp.register(agentWaitingItemsRoutes);
      await innerApp.register(projectAgentPolicyRoutes);
      await innerApp.register(projectAgentsRoutes);
      await innerApp.register(reviewQueueRoutes);
      await innerApp.register(suggestionRoutes);
      await innerApp.register(pendingActionRoutes);
      await innerApp.register(agentChangeRoutes);
      await innerApp.register(notificationRoutes);
      await innerApp.register(projectAgentEventsRoutes);
      await innerApp.register(projectDownloadRoute);
      await innerApp.register(fileDownloadRoute);
    });
  });
}
