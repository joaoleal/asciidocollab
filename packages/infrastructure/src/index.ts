/**
 * @packageDocumentation Barrel file for the infrastructure package.
 */

// database contention, answered as "retry"
export { DatabaseContentionError } from './persistence/database-contention';

// user/
export { PrismaUserRepository } from './persistence/user/prisma-user.repository';
export { PrismaSessionRepository } from './persistence/user/prisma-session.repository';
export { PrismaKeyBindingRepository } from './persistence/user/prisma-key-binding.repository';
export { PrismaUserInvitationRepository } from './persistence/user/prisma-user-invitation.repository';

// project/
export { PrismaProjectRepository } from './persistence/project/prisma-project.repository';
export { PrismaProjectMemberRepository } from './persistence/project/prisma-project-member.repository';
export { PrismaTemplateRepository } from './persistence/project/prisma-template.repository';
export { PrismaGitRepositoryRepository } from './persistence/project/prisma-git-repository.repository';

// git/
export { PrismaGitOperationRepository, type PrismaGitOperationRepositoryOptions } from './persistence/git/prisma-git-operation.repository';
export {
  BackgroundFetchYieldingGitOperationRepository,
  type BackgroundFetchYieldingOptions,
} from './persistence/git/background-fetch-yielding-git-operation.repository';
export { PrismaGitContentChangeMonitor } from './persistence/git/prisma-git-content-change-monitor';
export {
  PrismaGitWorkerPresence,
  type GitWorkerPresenceRecord,
  type GitWorkerHoldings,
  type GitWorkerReleaseOutcome,
  type HeldGitOperation,
  type HeldGitProjectLease,
} from './persistence/git/prisma-git-worker-presence';
export { PrismaProjectContentWrites } from './persistence/git/prisma-project-content-writes';
export { PrismaGitCredentialStore, type DecryptedGitCredential } from './persistence/git/prisma-git-credential-store';
export {
  PrismaGitCredentialRenewals,
  GIT_TOKEN_RENEWAL_MARGIN_MS,
  gitTokenState,
  type GitCredentialRenewalClaim,
  type GitTokenLifetime,
  type RenewedGitTokens,
} from './persistence/git/prisma-git-credential-renewals';
export { HttpGitCredentialRenewer, type HttpGitCredentialRenewerConfig } from './services/http-git-credential-renewer';
export {
  PrismaRepositoryWebhookRepository,
  type RepositoryWebhookRow,
  type RepositoryWebhookRowStore,
} from './persistence/git/prisma-repository-webhook.repository';
export {
  PrismaPendingWebhookDeregistrationRepository,
  type PendingWebhookDeregistrationStore,
} from './persistence/git/prisma-pending-webhook-deregistration.repository';
export { createWebhookProviderAdapterRegistry } from './services/git-webhooks/webhook-provider-adapter-registry';
export { PrismaCollaborationSessionRepository } from './persistence/project/prisma-collaboration-session-repository';
export { PrismaProjectRenderConfigRepository } from './persistence/project/prisma-project-render-config.repository';
export { PrismaProjectDictionaryRepository } from './persistence/grammar/prisma-project-dictionary.repository';
export { PrismaIgnoredLintRepository } from './persistence/grammar/prisma-ignored-lint.repository';

// file-tree/
export { PrismaFileNodeRepository } from './persistence/file-tree/prisma-file-node.repository';
export { PrismaDocumentRepository } from './persistence/file-tree/prisma-document.repository';
export { PrismaAssetRepository } from './persistence/file-tree/prisma-asset.repository';

// review/
export { PrismaReviewCommentRepository } from './persistence/review/prisma-review-comment.repository';
export { PrismaReviewReactionRepository } from './persistence/review/prisma-review-reaction.repository';
export { PrismaProposalRepository } from './persistence/review/prisma-proposal.repository';
export { PrismaAgentWaitingItemsRepository } from './persistence/review/prisma-agent-waiting-items.repository';
export { PrismaReviewMentionRepository } from './persistence/review/prisma-review-mention.repository';

// persistence/agent/
export { PrismaAgentClientRepository } from './persistence/agent/prisma-agent-client.repository';
export { PrismaAgentGrantRepository } from './persistence/agent/prisma-agent-grant.repository';
export { PrismaProjectAgentPolicyRepository } from './persistence/agent/prisma-project-agent-policy.repository';
export { PrismaPendingActionRepository } from './persistence/agent/prisma-pending-action.repository';
export { PrismaStagedAssetRepository } from './persistence/agent/prisma-staged-asset.repository';
export { FilesystemStagedAssetStore } from './persistence/storage/filesystem-staged-asset-store';
export { PrismaAgentEditIntentRepository } from './persistence/agent/prisma-agent-edit-intent.repository';
export { PrismaAgentChangeMarkerRepository } from './persistence/agent/prisma-agent-change-marker.repository';
export { PrismaAgentEditSessionRepository } from './persistence/agent/prisma-agent-edit-session.repository';
export { PrismaAgentRequestRepository } from './persistence/agent/prisma-agent-request.repository';
export { PrismaAgentUsageRepository } from './persistence/agent/prisma-agent-usage.repository';
export { PrismaAgentTokenRepository } from './persistence/agent/prisma-agent-token.repository';
export { PrismaAgentAuthorizationCodeRepository } from './persistence/agent/prisma-agent-authorization-code.repository';
export { PrismaAgentDeviceAuthorizationRepository } from './persistence/agent/prisma-agent-device-authorization.repository';
export { PrismaDeviceCodeAttemptRepository } from './persistence/agent/prisma-device-code-attempt.repository';
export { PrismaDpopReplayCache } from './persistence/agent/prisma-dpop-replay-cache';
export { PrismaAgentConsentDecisions } from './persistence/agent/prisma-agent-consent-decisions';

// persistence/notification/
export { PrismaNotificationRepository } from './persistence/notification/prisma-notification.repository';

// storage/
export { FilesystemProjectFileStore } from './persistence/storage/filesystem-project-file-store';
export { FilesystemYjsStateStore } from './persistence/storage/filesystem-yjs-state-store';

// auth-tokens/
export { PrismaEmailChangeTokenRepository } from './persistence/auth-tokens/prisma-email-change-token.repository';
export { PrismaEmailVerificationTokenRepository } from './persistence/auth-tokens/prisma-email-verification-token.repository';
export { PrismaPasswordResetTokenRepository } from './persistence/auth-tokens/prisma-password-reset-token.repository';

// admin/
export { PrismaAuditLogRepository } from './persistence/admin/prisma-audit-log.repository';
export { PrismaAuthAttemptTelemetryRepository } from './persistence/admin/prisma-auth-attempt-telemetry.repository';
export { PrismaSystemSettingRepository } from './persistence/admin/prisma-system-setting.repository';

export * from './services';
export { PrismaEditorPreferencesRepository } from './persistence/user/prisma-editor-preferences.repository';
export {
  FilesystemPdfExtensionSource,
  type FilesystemPdfExtensionSourceOptions,
} from './persistence/pdf-extensions/filesystem-pdf-extension-source';
export {
  verifyDatabaseCredentials,
  DatabasePasswordMissingError,
  DATABASE_PASSWORD_MISSING_MESSAGE,
  type DatabaseProbe,
} from './persistence/database/database-credentials';

// live/
export { SystemClock } from './live/system-clock';
export {
  InMemoryRevisionJournalStore,
  DEFAULT_MAX_JOURNAL_BYTES_PER_DOCUMENT,
  DEFAULT_MAX_REVISIONS_PER_DOCUMENT,
} from './live/in-memory-revision-journal-store';
export { InMemoryAgentFileActivityStore } from './live/in-memory-agent-file-activity-store';
export { InMemoryRegionClaimStore } from './live/in-memory-region-claim-store';
