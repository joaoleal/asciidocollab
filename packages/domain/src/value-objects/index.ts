/** @file Barrel re-exports for value-objects. */
// AsciiDoc file-name rule + project-path security/relative-path rules (pure domain primitives).
export { isAsciiDocumentFileName, ASCIIDOC_EXTENSIONS } from './files/asciidoc-file-name';
export { isSearchableTextFile } from './files/searchable-text-file';
export { resolveSandboxedPath } from './files/sandboxed-path';
export type { SandboxedPathResult } from './files/sandboxed-path';
export { relativeProjectPath, toProjectRelative } from './files/relative-project-path';
export {
  hasReservedMetadataSegment,
  isProjectContentPath,
  isReservedMetadataName,
  toRepositoryRelativePath,
} from './files/repository-path';
export { isCommitHash } from './git/commit-hash';
export { isGitBranchName } from './git/git-branch-name';
export { gitRemoteUrlCarriesCredentials, isValidGitRemoteUrl } from './git/git-remote-url';
export { Uuid } from './ids/uuid';
export { UserId } from './ids/user-id';
export { ProjectId } from './ids/project-id';
export { FileNodeId } from './ids/file-node-id';
export { DocumentId } from './ids/document-id';
export { AgentClientId } from './ids/agent-client-id';
export { AgentGrantId } from './ids/agent-grant-id';
export { PendingActionId } from './ids/pending-action-id';
export { StagedAssetId } from './ids/staged-asset-id';
export { AgentEditSessionId } from './ids/agent-edit-session-id';
export { AgentChangeMarkerId } from './ids/agent-change-marker-id';
export { ProposalId } from './ids/proposal-id';
export { NotificationId } from './ids/notification-id';
export { GitRepositoryId } from './ids/git-repository-id';
export { GitOperationId } from './ids/git-operation-id';
export { GitConflictId } from './ids/git-conflict-id';
export { RepositoryWebhookId } from './ids/repository-webhook-id';
export { TemplateId } from './ids/template-id';
export { AuditLogId } from './ids/audit-log-id';
export { AuthAttemptTelemetryId } from './ids/auth-attempt-telemetry-id';
export { ContentId } from './ids/content-id';
export { ProjectRenderConfigId } from './ids/project-render-config-id';
export { ProjectDictionaryTermId } from './ids/project-dictionary-term-id';
export { IgnoredLintId } from './ids/ignored-lint-id';
export { YjsStateId } from './ids/yjs-state-id';
export { Email } from './identity/email';
export { DISPLAY_NAME_MAX_CHARACTERS, displayNameProblem, hasHiddenCharacters } from './identity/display-name';
export { FilePath } from './files/file-path';
export { FileName } from './files/file-name';
export { ProjectName } from './project/project-name';
export { Role } from './identity/role';
export { GitProvider } from './project/git-provider';
export { DATA_CENTER_SERVER_URL_MAX_LENGTH } from './project/data-center-server-url';
export { GIT_PROVIDER_STRATEGIES, findGitProviderStrategy } from './project/git-provider-strategies';
export type { GitProviderStrategy } from './project/git-provider-strategies';
export { HistoryCursor, HISTORY_CURSOR_MAX_OFFSET } from './git/history-cursor';
export { MimeType } from './files/mime-type';
export { FileNodeType } from './files/file-node-type';
export { TemplateCategory } from './project/template-category';
export { Timestamps } from './common/timestamps';
export { PasswordResetTokenId } from './ids/password-reset-token-id';
export { EmailChangeTokenId } from './ids/email-change-token-id';
export { validatePassword } from './identity/password-policy';
export type { PasswordPolicy } from './identity/password-policy';
export { UserInvitationId } from './ids/user-invitation-id';
export { EmailVerificationTokenId } from './ids/email-verification-token-id';

export { EditorPreferencesId } from './ids/editor-preferences-id';
export { EditorTheme } from './editor/editor-theme';
export type { EditorThemeValue } from './editor/editor-theme';
export { PreviewStyle, isPreviewStyleValue } from './editor/preview-style';
export type { PreviewStyleValue } from './editor/preview-style';
export { ToolbarRows } from './editor/toolbar-rows';
export type { ToolbarRowsValue } from './editor/toolbar-rows';
export { ReviewCommentId } from './ids/review-comment-id';
export { ReviewReactionId } from './ids/review-reaction-id';
export { ReviewMentionId } from './ids/review-mention-id';
export { AgentRequestId } from './ids/agent-request-id';
export { ReviewAnchor } from './review/review-anchor';
export type { AnchorQuote } from './review/review-anchor';
export {
  REJECT_REASON_MAX_LENGTH,
  SUGGESTION_TEXT_MAX_BYTES,
  type SuggestionDetails,
} from './review/suggestion-details';

// agent/
export * from './agent';

// live/
export * from './live';
