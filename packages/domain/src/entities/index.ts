/** @file Barrel re-exports for entities. */
export { User, type UserChanges } from './user';
export { Project } from './project';
export { ProjectMember } from './project-member';
export { FileNode } from './file-node';
export { Document } from './document';
export { GitRepository } from './git-repository';
export { GitOperation } from './git-operation';
export { GitConflict } from './git-conflict';
export { RepositoryWebhook, MISSED_DELIVERY_GRACE_MS } from './repository-webhook';
export { Asset } from './asset';
export { Template } from './template';
export { AuditLog } from './audit-log';
export {
  AuthAttemptTelemetry,
  AUTH_ATTEMPT_FAILED_SIGN_IN,
  AUTH_ATTEMPT_PASSWORD_RESET_REQUEST,
} from './auth-attempt-telemetry';
export type { AuthAttemptEventType } from './auth-attempt-telemetry';
export { PasswordResetToken } from './password-reset-token';
export { EmailChangeToken } from './email-change-token';
export { UserInvitation } from './user-invitation';
export { EmailVerificationToken } from './email-verification-token';
export type { KeyBinding } from './key-binding';
export { EditorPreferences } from './editor-preferences';
export { ProjectRenderConfig, type RenderConfigData } from './project-render-config';
export { ProjectDictionaryTerm } from './project-dictionary-term';
export { IgnoredLint } from './ignored-lint';
export { ReviewComment, type ReviewItemVersion } from './review-comment';
export { ReviewReaction } from './review-reaction';
export { ReviewMention, type ReviewMentionData } from './review-mention';
export { AgentRequest, type AgentRequestData } from './agent/agent-request';
export { Proposal, PROPOSAL_TITLE_MAX_LENGTH, PROPOSAL_RATIONALE_MAX_LENGTH, type ProposalData } from './proposal';
export {
  AgentClient,
  AGENT_CLIENT_NAME_MAX_LENGTH,
  CLIENT_PAGE_MAX_AGE_MS,
  CLIENT_PAGE_RETRY_MS,
  type AgentClientData,
  type AgentClientPageContent,
} from './agent/agent-client';
export {
  AgentGrant,
  AGENT_GRANT_MAX_PATH_PATTERNS,
  AGENT_GRANT_USE_RECORD_INTERVAL_MS,
  grantPathPatterns,
  type AgentGrantIssue,
  type AgentGrantAccessChange,
  type AgentGrantProject,
  type AgentGrantProjectData,
  type AgentGrantData,
  type AgentGrantQuotas,
} from './agent/agent-grant';
export {
  ProjectAgentPolicy,
  type AgentDeletionThresholds,
  type ProjectAgentPolicyChange,
  type ProjectAgentPolicyChangeContext,
  type ProjectAgentPolicyData,
} from './agent/project-agent-policy';
export { PendingAction, PENDING_ACTION_LIFETIME_MS, type PendingActionData } from './agent/pending-action';
export { StagedAsset, STAGED_ASSET_LIFETIME_MS, type StagedAssetData } from './agent/staged-asset';
export { AgentChangeMarker, AGENT_CHANGE_MARKER_DAYS, type AgentChangeMarkerData } from './agent/agent-change-marker';
export {
  AgentEditSession,
  AGENT_EDIT_SESSION_LIFETIME_MS,
  EDIT_SESSION_FILES_MAX,
  EDIT_SESSION_REGIONS_MAX,
  OPEN_EDIT_SESSIONS_MAX,
  type AgentEditSessionData,
  type AgentEditSessionOpening,
} from './agent/agent-edit-session';
export { Notification, NOTIFICATION_TEXT_MAX_LENGTH, type NotificationData } from './notification';
