/** @file Barrel re-exports for all domain port interfaces. */

// user/
export type { UserRepository } from './user/user.repository';
export type { SessionRepository } from './user/session.repository';
export type { KeyBindingRepository } from './user/key-binding.repository';
export type { UserInvitationRepository } from './user/user-invitation.repository';
export type { EditorPreferencesRepository } from './user/editor-preferences.repository';

// project/
export type { ProjectRepository, PaginationParameters, PaginatedProjects } from './project/project.repository';
export type { ProjectMemberRepository } from './project/project-member.repository';
export type { ProjectDictionaryRepository } from './grammar/project-dictionary.repository';
export type { IgnoredLintRepository } from './grammar/ignored-lint.repository';
export type { TemplateRepository } from './project/template.repository';
export type { GitRepositoryRepository, RefreshedSyncStatusFields } from './project/git-repository.repository';
export type { CollaborationSessionRepository } from './project/collaboration-session.repository';
export type { ProjectRenderConfigRepository } from './project/project-render-config.repository';
export type { ActiveCloneRegistry } from './project/active-clone-registry';

// git/
export type { GitContentChangeMonitor } from './git/git-content-change-monitor';
export type { ProjectContentWrites } from './git/project-content-writes';
export type {
  ProjectGitAccess,
  ProjectGitChange,
  ProjectGitChangeState,
  ProjectGitChangedFile,
  ProjectGitCommit,
  ProjectGitDiffQuery,
  ProjectGitHistoryPage,
  ProjectGitHistoryQuery,
  ProjectGitOutgoing,
  ProjectGitStatus,
} from './git/project-git-access';
export type { GitCredentialStore, GitCredentialRecord, GitCredentialSaveInput } from './git/git-credential-store';
export type { ConflictStageStore, ConflictStages, ConflictUndoSnapshot, GitOperationOutcomeState } from './git/conflict-stage-store';
export type {
  GitOperationRepository,
  GitGuardOptions,
  GitGuardPurpose,
  EnqueueGitOperationInput,
  CreateGitConflictInput,
  GitOperationTransitionTarget,
  GitOperationTransitionInput,
} from './git/git-operation-repository';
export { GIT_GUARD_PURPOSES, GIT_OPERATION_LEGAL_TRANSITIONS } from './git/git-operation-repository';
export type {
  GitCommandRunner,
  GitReadPort,
  GitMutationPort,
  GitRemotePort,
  GitWorkingTreeStatus,
  GitIgnoredListing,
  GitStatusOptions,
  GitPendingChange,
  GitPendingChangeType,
  GitPendingChangeState,
  GitRemoteAccessCheck,
  GitRemoteBranchListing,
  GitCloneInput,
  ClonedFileEntry,
  ClonedRepository,
  GitSkippedEntry,
  GitSkippedEntryKind,
  GitCommitAuthor,
  GitCommitFlushEntry,
  GitCommitInput,
  GitCommitResult,
  GitIndexSnapshot,
  GitPushInput,
  GitPushResult,
  GitPushError,
  GitInitializeInput,
  GitInitializeOutcome,
  GitAttachInput,
  GitAttachOutcome,
  GitAttachError,
  GitInitializeError,
  GitFetchInput,
  GitFetchResult,
  GitPublishedFetchResult,
  GitBehindAhead,
  GitMergeInput,
  GitMergeFileChange,
  GitMergeConflictPath,
  GitMergeOutcome,
  GitCheckoutInput,
  GitCheckoutOutcome,
  GitBranchList,
  GitCreateBranchInput,
  GitCreatedBranch,
  GitConflictResolutionChoice,
  GitResolveMergeInput,
  GitResolveMergeOutcome,
  GitRestoreToSnapshotInput,
  GitResolveSwitchInput,
  GitFinishedOperation,
  GitInterruptedOperation,
  GitRestoreOutcome,
  GitLogEntry,
  GitLogOptions,
  GitLogPage,
  GitDiffInput,
  GitDiffResult,
  GitListChangedFilesInput,
  GitChangedFile,
  GitFileVersion,
  GitReadFileVersionsInput,
  GitFileVersions,
  GitPreviewPullInput,
  GitPreviewPullResult,
  GitPreviewPushInput,
  GitPreviewPushResult,
  GitBlameLine,
  GitContentState,
  GitDiscardInput,
  GitAmendInput,
  GitAmendError,
} from './git/git-command-runner';
export type { RepositoryWebhookRepository } from './git/repository-webhook-repository';
export type {
  PendingWebhookDeregistration,
  PendingWebhookDeregistrationRepository,
} from './git/pending-webhook-deregistration-repository';
export type {
  RepositoryWebhookRegistrar,
  RepositoryWebhookRegistrarRegistry,
  RepositoryWebhookDeregistrar,
  WebhookProviderFailureReason,
  WebhookProviderFailure,
  WebhookProviderCredential,
  WebhookRegistrationRequest,
  WebhookDeregistrationRequest,
  WebhookRegistrationOutcome,
  WebhookDeregistrationOutcome,
  WebhookLookupRequest,
  WebhookLookupOutcome,
  WebhookVerificationRequest,
  WebhookVerificationOutcome,
} from './git/repository-webhook-registrar';
export type {
  WebhookDelivery,
  WebhookEvent,
  WebhookDeliveryVerifier,
  WebhookEventParser,
  WebhookProviderAdapter,
  WebhookProviderAdapterRegistry,
} from './git/webhook-delivery';

// file-tree/
export type { FileNodeRepository } from './file-tree/file-node.repository';
export type { DocumentRepository } from './file-tree/document.repository';
export type { AssetRepository } from './file-tree/asset.repository';

// storage/
export type { PlacedFile, ProjectFileStore, StagedFile } from './storage/project-file-store';
export type { YjsStateStore } from './storage/yjs-state-store';
export type { CollaborativeContentEditor, ContentReplacement } from './storage/collaborative-content-editor';
export type { CollaborativeContentReader } from './storage/collaborative-content-reader';
export type { CollaborativeContentWriter } from './storage/collaborative-content-writer';
export type { CollaborativeContentSaver, SaveHandOffError } from './storage/collaborative-content-saver';
export type { CollaborativeWritebackFlusher, FlushWritebacksOptions } from './storage/collaborative-writeback-flusher';
export type { StructuredCollaborativeEditor, StructuredReplacementSpec } from './storage/structured-collaborative-editor';
export { MAX_PLACES_TO_FOLLOW } from './storage/collaborative-document-service';
export type {
  CollaborativeDocumentService,
  LiveDocumentKey,
  ContentVersionNumber,
  CollaborativeReadError,
  CollaborativeWriteError,
  VersionedContent,
  RevisionAuthor,
  DocumentChange,
  LineSpan,
  AgentSessionPresence,
  SessionToReport,
  SessionDocumentChanges,
  AgentInFile,
  PersonInFile,
  FilePresence,
  ChangesSince,
  EditAnchor,
  HeldChange,
  LiveEditAnchor,
  AnchoredEdit,
  ChangeAttribution,
  DeletionThreshold,
  ApplyAnchoredEditsRequest,
  FollowingRange,
  AnchoredEditOutcome,
  ClaimHolder,
  ApplyAnchoredEditsResult,
  SuggestionApplication,
  AnchorPlacesRequest,
  AnchorPlacesResult,
  AnchoredPlace,
  PlaceToFollow,
  ApplySuggestionsRequest,
  SuggestionApplicationOutcome,
  ApplySuggestionsResult,
  RegionClaimRequest,
  RefusedClaim,
  AgentPresenceRequest,
  AgentPresenceResult,
} from './storage/collaborative-document-service';

// text/
export type { RegexEngine, RegexFlags, MatchBudget, MatchSpan, CompiledMatcher } from './text/regex-engine';

// auth-tokens/
export type { EmailChangeTokenRepository } from './auth-tokens/email-change-token.repository';
export type { EmailVerificationTokenRepository } from './auth-tokens/email-verification-token.repository';
export type { PasswordResetTokenRepository } from './auth-tokens/password-reset-token.repository';

// admin/
export type { AuditLogRepository, AuditLogFilters, PaginationOptions, PagedResult } from './admin/audit-log.repository';
export type { AuthAttemptTelemetryRepository, AuthAttemptTelemetryFilters, RecordAuthAttemptInput } from './admin/auth-attempt-telemetry.repository';
export type { SystemSettingRepository } from './admin/system-setting.repository';

// observability/
export type { Logger } from './observability/logger';

// review/
export type {
  ReviewCommentRepository,
  ListByDocumentOptions,
  ListByProjectFilters,
  SuggestionExpiry,
  SuggestionFilters,
  SuggestionKey,
  SuggestionVersion,
} from './review/review-comment.repository';
export type {
  AgentWaitingItem,
  AgentWaitingItemKind,
  AgentWaitingItemsRepository,
  AgentWaitingItemVersion,
  AgentWaitingScope,
  DeclinedAgentItems,
} from './review/agent-waiting-items.repository';
export type { ProposalRepository, ProposalWrite, SuggestionReplacement } from './review/proposal.repository';
export type { ReviewReactionRepository } from './review/review-reaction.repository';
export type { ReviewMentionRepository } from './review/review-mention.repository';
export type { AgentRequestRepository } from './agent/agent-request.repository';

// pdf-extensions/
export type {
  PdfExtensionSourcePort,
  PdfExtensionListing,
  DiscoveredPdfExtension,
  ExcludedPdfExtension,
} from './pdf-extensions/pdf-extension-source.port';

// agent/
export type { AgentClientRepository } from './agent/agent-client.repository';
export type { AgentGrantRepository } from './agent/agent-grant.repository';
export type { ProjectAgentPolicyRepository } from './agent/project-agent-policy.repository';
export type {
  OpenActionFilter,
  PendingActionDecision,
  PendingActionKey,
  PendingActionRepository,
  PendingActionSummary,
  WaitingLimits,
} from './agent/pending-action.repository';
export type { AgentChangeMarkerRepository, LastDirectChange } from './agent/agent-change-marker.repository';
export type { AgentEditIntentRepository } from './agent/agent-edit-intent.repository';
export type { AgentEditSessionRepository } from './agent/agent-edit-session.repository';
export type { AgentUsageRepository, AgentUsageConsumption } from './agent/agent-usage.repository';
export type { AgentTokenRepository, AgentTokenRecord, RefreshRotation } from './agent/agent-token.repository';
export type {
  AgentAuthorizationCodeRepository,
  AgentAuthorizationCodeRecord,
  AgentConsentedAccess,
  AuthorizationCodeConsumption,
} from './agent/agent-authorization-code.repository';
export type {
  AgentDeviceAuthorizationRepository,
  AgentDeviceAuthorizationRecord,
  AgentDeviceRequest,
  DevicePollPacing,
} from './agent/agent-device-authorization.repository';
export type {
  DeviceCodeAttemptRepository,
  DeviceCodeAttemptWindow,
  DeviceCodeAttemptCount,
} from './agent/device-code-attempt.repository';
export type { DpopProofVerifier, DpopProofExpectations, VerifiedDpopProof } from './agent/dpop-proof-verifier';
export type { DpopReplayCache } from './agent/dpop-replay-cache';
export type { DpopNonceIssuer } from './agent/dpop-nonce-issuer';
export type { AgentConsentRequests, AuthorizationQuery, PendingConsent } from './agent/agent-consent-requests';
export type { AgentConsentDecisions } from './agent/agent-consent-decisions';
export { utcDay } from './agent/agent-usage.repository';

// notification/
export type {
  NotificationRepository,
  NotificationCursor,
  NotificationListOptions,
} from './notification/notification.repository';

// events/
export type { AgentFileChangeKind, ProjectEvent, ProjectEventPublisher } from './events/project-event-publisher';
export type { AgentStreamCredential, AgentStreamEntry, StreamRegistry, AgentStreamSelector, AgentWorkSelector } from './events/stream-registry';
export { streamMatches } from './events/stream-registry';

// time/
export type { Clock } from './time/clock';

// live/
export type { RevisionJournalStore, JournalChange, JournalSince } from './live/revision-journal-store';
export type { AgentFileActivityStore, AgentFileTouch, ActiveAgent } from './live/agent-file-activity-store';
export type { LiveDocumentGateway, LiveTextDocument, LiveRange, LivePerson } from './live/live-document-gateway';
export { selectsClaim } from './live/region-claim-store';
export type { RegionClaimStore, ClaimAttempt, ClaimSelection } from './live/region-claim-store';
export type { AgentPresencePublisher, AgentPresenceEntry, PublishedClaim, PublishedPlace } from './live/agent-presence-publisher';

// content/
export type { MediaTypeSniffer } from './content/media-type-sniffer';
export type { SvgValidator, SvgVerdict } from './content/svg-validator';
export type { StagedAssetRepository, StagedAssetStore } from './agent/staged-asset.repository';
