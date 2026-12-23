-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "public";

-- CreateEnum
CREATE TYPE "Role" AS ENUM ('VIEWER', 'EDITOR', 'OWNER');

-- CreateEnum
CREATE TYPE "RegistrationMethod" AS ENUM ('SELF_REGISTERED', 'INVITED');

-- CreateEnum
CREATE TYPE "FileNodeType" AS ENUM ('FILE', 'FOLDER');

-- CreateEnum
CREATE TYPE "GitProvider" AS ENUM ('GITHUB', 'GITLAB', 'BITBUCKET', 'BITBUCKET_DATACENTER');

-- CreateEnum
CREATE TYPE "GitRepositoryWebhookStatus" AS ENUM ('PENDING', 'ACTIVE', 'FAILED');

-- CreateEnum
CREATE TYPE "GitSyncStatus" AS ENUM ('UP_TO_DATE', 'AHEAD', 'BEHIND', 'DIVERGED', 'CONFLICTED', 'DISCONNECTED', 'NEEDS_REAUTH');

-- CreateEnum
CREATE TYPE "GitGuardPurpose" AS ENUM ('CONNECT', 'DISCONNECT', 'REATTACH', 'INITIALIZE', 'STAGE', 'COMMIT', 'AMEND', 'DISCARD', 'UNDO_PULL', 'ENQUEUE');

-- CreateEnum
CREATE TYPE "GitOperationKind" AS ENUM ('IMPORT', 'INITIALIZE', 'CONNECT', 'DISCONNECT', 'COMMIT', 'PUSH', 'PULL', 'FETCH', 'BRANCH_CREATE', 'BRANCH_SWITCH', 'RESOLVE', 'DISCARD', 'AMEND', 'UNDO_PULL');

-- CreateEnum
CREATE TYPE "GitOperationState" AS ENUM ('QUEUED', 'RUNNING', 'AWAITING_CONFLICT', 'SUCCEEDED', 'FAILED', 'ABORTED');

-- CreateEnum
CREATE TYPE "ReviewItemKind" AS ENUM ('COMMENT', 'TASK', 'SUGGESTION');

-- CreateEnum
CREATE TYPE "ReviewItemStatus" AS ENUM ('OPEN', 'IN_PROGRESS', 'RESOLVED', 'WONTFIX');

-- CreateEnum
CREATE TYPE "AnchorState" AS ENUM ('LOCATED', 'SECTION', 'DETACHED');

-- CreateEnum
CREATE TYPE "AgentClientState" AS ENUM ('PENDING', 'APPROVED', 'SUSPENDED', 'REMOVED');

-- CreateEnum
CREATE TYPE "AgentClientCreatedVia" AS ENUM ('ADMIN', 'DYNAMIC_REGISTRATION');

-- CreateEnum
CREATE TYPE "AgentClientGrantType" AS ENUM ('authorization_code', 'device_code', 'refresh_token', 'token_exchange');

-- CreateEnum
CREATE TYPE "AgentScope" AS ENUM ('projects:read', 'files:read', 'review:read', 'review:write', 'files:write', 'files:create', 'files:delete', 'git:read', 'git:commit');

-- CreateEnum
CREATE TYPE "AgentGrantState" AS ENUM ('ACTIVE', 'PAUSED', 'REVOKED');

-- CreateEnum
CREATE TYPE "AgentGrantPauseReason" AS ENUM ('USER', 'QUOTA');

-- CreateEnum
CREATE TYPE "AgentGrantRevokedReason" AS ENUM ('USER', 'REVOKE_ALL', 'PASSWORD_CHANGED', 'PASSWORD_RESET', 'ACCOUNT_DELETED', 'REFRESH_REUSE', 'CODE_REUSE', 'KEY_MISMATCH', 'TOKEN_REVOKED', 'NO_PROJECTS', 'IDLE', 'EXPIRED', 'CLIENT_REMOVED');

-- CreateEnum
CREATE TYPE "AgentGrantProjectRemovedReason" AS ENUM ('MEMBER_REMOVED', 'OWNER_DISCONNECTED', 'USER_NARROWED');

-- CreateEnum
CREATE TYPE "AgentTokenKind" AS ENUM ('ACCESS', 'REFRESH');

-- CreateEnum
CREATE TYPE "AgentTokenAudience" AS ENUM ('AGENT_API', 'MCP');

-- CreateEnum
CREATE TYPE "AgentDeviceAuthorizationState" AS ENUM ('PENDING', 'APPROVED', 'DENIED', 'EXPIRED');

-- CreateEnum
CREATE TYPE "ProjectAgentPolicyMode" AS ENUM ('DISABLED', 'SUGGEST_ONLY', 'ALLOWED');

-- CreateEnum
CREATE TYPE "ProjectAgentDeleteMove" AS ENUM ('NEVER', 'WITH_APPROVAL', 'WITHOUT_APPROVAL');

-- CreateEnum
CREATE TYPE "PendingActionKind" AS ENUM ('DELETE', 'MOVE', 'OVERSIZE_EDIT', 'BINARY_REPLACE', 'PUSH', 'DIRECT_WRITE');

-- CreateEnum
CREATE TYPE "PendingActionState" AS ENUM ('PENDING', 'APPROVED', 'APPLIED', 'REJECTED', 'EXPIRED', 'CANCELLED', 'FAILED');

-- CreateEnum
CREATE TYPE "SuggestionOperation" AS ENUM ('REPLACE', 'INSERT', 'DELETE', 'CREATE_FILE', 'ADD_BINARY', 'REPLACE_BINARY');

-- CreateEnum
CREATE TYPE "SuggestionOutcome" AS ENUM ('OPEN', 'ACCEPTING', 'OUTDATED');

-- CreateEnum
CREATE TYPE "AgentActivity" AS ENUM ('READING', 'EDITING', 'PROPOSING', 'WAITING_APPROVAL');

-- CreateEnum
CREATE TYPE "NotificationKind" AS ENUM ('AGENT_PAUSED_QUOTA', 'AGENT_DISCONNECTED_BY_OWNER', 'AGENT_REVOKED', 'AGENT_IDLE_REVOKED', 'PROPOSAL_WAITING', 'PENDING_ACTION_WAITING', 'PROJECT_AGENT_POLICY_CHANGED', 'MENTIONED', 'AGENT_FALLBACK_NO_GIT');

-- CreateEnum
CREATE TYPE "AgentRequestNotDeliveredReason" AS ENUM ('NOT_ALLOWED', 'FROM_AGENT', 'GRANT_INACTIVE', 'TEXT_CHANGED');

-- CreateTable
CREATE TABLE "User" (
    "id" UUID NOT NULL,
    "email" TEXT NOT NULL,
    "displayName" TEXT NOT NULL,
    "passwordHash" TEXT,
    "passwordHistory" TEXT[],
    "samlSubject" TEXT,
    "mfaSecret" TEXT,
    "isAdmin" BOOLEAN NOT NULL DEFAULT false,
    "emailVerified" BOOLEAN NOT NULL DEFAULT true,
    "registrationMethod" "RegistrationMethod" NOT NULL DEFAULT 'SELF_REGISTERED',
    "avatarKey" TEXT,
    "appTheme" TEXT NOT NULL DEFAULT 'system',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "User_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Project" (
    "id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "tags" JSONB,
    "language" TEXT,
    "archivedAt" TIMESTAMP(3),
    "mainFileNodeId" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Project_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProjectMember" (
    "projectId" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "role" "Role" NOT NULL,
    "joinedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ProjectMember_pkey" PRIMARY KEY ("projectId","userId")
);

-- CreateTable
CREATE TABLE "FileNode" (
    "id" UUID NOT NULL,
    "projectId" UUID NOT NULL,
    "parentId" UUID,
    "name" TEXT NOT NULL,
    "type" "FileNodeType" NOT NULL,
    "path" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "FileNode_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Document" (
    "id" UUID NOT NULL,
    "fileNodeId" UUID NOT NULL,
    "contentId" UUID NOT NULL,
    "yjsStateId" UUID NOT NULL,
    "mimeType" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Document_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "collaboration_sessions" (
    "id" UUID NOT NULL,
    "projectId" UUID NOT NULL,
    "documentId" UUID NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "collaboration_sessions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "assets" (
    "id" UUID NOT NULL,
    "mimeType" TEXT NOT NULL,
    "sizeBytes" BIGINT NOT NULL,
    "sha256" TEXT,
    "uploadedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3),

    CONSTRAINT "assets_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Template" (
    "id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "category" TEXT NOT NULL,
    "sourceProjectId" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Template_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "GitRepository" (
    "id" UUID NOT NULL,
    "projectId" UUID NOT NULL,
    "provider" "GitProvider" NOT NULL,
    "remoteUrl" TEXT NOT NULL,
    "credentialRef" TEXT NOT NULL,
    "currentBranch" TEXT NOT NULL DEFAULT 'main',
    "defaultBranch" TEXT,
    "lastKnownRemoteHead" TEXT,
    "syncStatus" "GitSyncStatus" NOT NULL DEFAULT 'UP_TO_DATE',
    "connectedByUserId" UUID,
    "lastSyncAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "GitRepository_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "GitRepositoryWebhook" (
    "id" UUID NOT NULL,
    "gitRepositoryId" UUID NOT NULL,
    "projectId" UUID NOT NULL,
    "provider" "GitProvider" NOT NULL,
    "status" "GitRepositoryWebhookStatus" NOT NULL DEFAULT 'PENDING',
    "providerHookId" TEXT,
    "failureReason" TEXT,
    "failureDetail" TEXT,
    "encryptedSecret" TEXT,
    "lastAttemptAt" TIMESTAMP(3),
    "lastDeliveryAt" TIMESTAMP(3),
    "refreshRequestedAt" TIMESTAMP(3),
    "lastVerifiedAt" TIMESTAMP(3),
    "missedDeliveryAt" TIMESTAMP(3),
    "claimToken" UUID,
    "claimExpiresAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "GitRepositoryWebhook_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "GitWebhookDeregistration" (
    "id" UUID NOT NULL,
    "projectId" UUID NOT NULL,
    "webhookId" UUID NOT NULL,
    "provider" "GitProvider" NOT NULL,
    "remoteUrl" TEXT NOT NULL,
    "providerHookId" TEXT,
    "encryptedToken" TEXT NOT NULL,
    "accountUsername" TEXT,
    "serverUrl" TEXT,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "nextAttemptAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "GitWebhookDeregistration_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "GitCredential" (
    "id" UUID NOT NULL,
    "projectId" UUID NOT NULL,
    "provider" "GitProvider" NOT NULL,
    "encryptedToken" TEXT NOT NULL,
    "tokenHint" TEXT,
    "accountUsername" TEXT,
    "serverUrl" TEXT,
    "encryptedRefreshToken" TEXT,
    "tokenExpiresAt" TIMESTAMP(3),
    "renewalClaimId" UUID,
    "renewalClaimedAt" TIMESTAMP(3),
    "createdByUserId" UUID NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "GitCredential_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "GitOperation" (
    "id" UUID NOT NULL,
    "projectId" UUID NOT NULL,
    "kind" "GitOperationKind" NOT NULL,
    "state" "GitOperationState" NOT NULL DEFAULT 'QUEUED',
    "branch" TEXT,
    "expectedCommits" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "triggeredByUserId" UUID NOT NULL,
    "progress" INTEGER NOT NULL DEFAULT 0,
    "heartbeatAt" TIMESTAMP(3),
    "claimId" UUID,
    "workerId" TEXT,
    "errorCode" TEXT,
    "driftSummary" JSONB,
    "startedAt" TIMESTAMP(3),
    "finishedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "GitOperation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "GitConflict" (
    "id" UUID NOT NULL,
    "operationId" UUID NOT NULL,
    "path" TEXT NOT NULL,
    "isBinary" BOOLEAN NOT NULL DEFAULT false,
    "resolved" BOOLEAN NOT NULL DEFAULT false,
    "resolution" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "GitConflict_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "GitWorker" (
    "id" TEXT NOT NULL,
    "instanceId" UUID NOT NULL,
    "heartbeatAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "GitWorker_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "GitProjectLock" (
    "projectId" UUID NOT NULL,
    "holderId" UUID NOT NULL,
    "workerId" TEXT,
    "purpose" "GitGuardPurpose",
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "GitProjectLock_pkey" PRIMARY KEY ("projectId")
);

-- CreateTable
CREATE TABLE "ProjectContentWrite" (
    "id" UUID NOT NULL,
    "projectId" UUID NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ProjectContentWrite_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AuditLog" (
    "id" UUID NOT NULL,
    "userId" UUID,
    "projectId" UUID,
    "action" TEXT NOT NULL,
    "resourceType" TEXT NOT NULL,
    "resourceId" TEXT NOT NULL,
    "timestamp" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "metadata" JSONB,

    CONSTRAINT "AuditLog_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AuthAttemptTelemetry" (
    "id" UUID NOT NULL,
    "eventType" TEXT NOT NULL,
    "identifier" TEXT NOT NULL,
    "ipAddress" TEXT NOT NULL,
    "userAgent" TEXT,
    "windowStart" TIMESTAMP(3) NOT NULL,
    "attemptCount" INTEGER NOT NULL DEFAULT 1,
    "firstAttemptAt" TIMESTAMP(3) NOT NULL,
    "lastAttemptAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AuthAttemptTelemetry_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Session" (
    "id" TEXT NOT NULL,
    "userId" UUID,
    "sid" TEXT NOT NULL,
    "data" JSONB NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Session_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PasswordResetToken" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "usedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PasswordResetToken_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EmailChangeToken" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "pendingEmail" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "usedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "EmailChangeToken_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "UserInvitation" (
    "id" UUID NOT NULL,
    "recipientEmail" TEXT NOT NULL,
    "invitedByUserId" UUID,
    "tokenHash" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "acceptedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "UserInvitation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EmailVerificationToken" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "usedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "EmailVerificationToken_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SystemSetting" (
    "key" TEXT NOT NULL,
    "value" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SystemSetting_pkey" PRIMARY KEY ("key")
);

-- CreateTable
CREATE TABLE "UserKeyBinding" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "action" TEXT NOT NULL,
    "keyCombo" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "UserKeyBinding_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "editor_preferences" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "fontSize" INTEGER NOT NULL DEFAULT 14,
    "theme" TEXT NOT NULL DEFAULT 'default',
    "scrollSyncEnabled" BOOLEAN NOT NULL DEFAULT false,
    "softWrap" BOOLEAN NOT NULL DEFAULT true,
    "previewStyle" TEXT NOT NULL DEFAULT 'print',
    "spellcheckEnabled" BOOLEAN NOT NULL DEFAULT true,
    "minimapEnabled" BOOLEAN NOT NULL DEFAULT false,
    "privateCommitEmail" BOOLEAN NOT NULL DEFAULT false,
    "toolbarRows" INTEGER NOT NULL DEFAULT 2,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "editor_preferences_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "project_render_configs" (
    "id" UUID NOT NULL,
    "projectId" UUID NOT NULL,
    "config" JSONB NOT NULL DEFAULT '{}',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "project_render_configs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "project_dictionary_terms" (
    "id" UUID NOT NULL,
    "projectId" UUID NOT NULL,
    "term" TEXT NOT NULL,
    "createdByUserId" UUID NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "project_dictionary_terms_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ignored_lints" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "documentId" UUID NOT NULL,
    "ignoredLintsJson" TEXT NOT NULL DEFAULT '',
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ignored_lints_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "review_comments" (
    "id" UUID NOT NULL,
    "projectId" UUID NOT NULL,
    "documentId" UUID,
    "parentId" UUID,
    "kind" "ReviewItemKind" NOT NULL,
    "body" TEXT NOT NULL,
    "authorId" UUID,
    "status" "ReviewItemStatus",
    "assigneeId" UUID,
    "assigneeGrantId" UUID,
    "dueDate" DATE,
    "resolvedAt" TIMESTAMP(3),
    "resolvedById" UUID,
    "anchorRelPos" BYTEA,
    "anchorQuotePrefix" TEXT,
    "anchorQuoteExact" TEXT,
    "anchorQuoteSuffix" TEXT,
    "anchorLineHint" INTEGER,
    "anchorSectionId" TEXT,
    "anchorState" "AnchorState" NOT NULL DEFAULT 'LOCATED',
    "suggestionOp" "SuggestionOperation",
    "suggestionText" TEXT,
    "suggestionAssetId" UUID,
    "suggestionTargetPath" TEXT,
    "targetFileNodeId" UUID,
    "baseAssetSha256" TEXT,
    "outcome" "SuggestionOutcome",
    "rejectReason" TEXT,
    "proposalId" UUID,
    "grantId" UUID,
    "answersThreadId" UUID,
    "requestedById" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "review_comments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "review_reactions" (
    "id" UUID NOT NULL,
    "reviewCommentId" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "emoji" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "review_reactions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "agent_clients" (
    "id" UUID NOT NULL,
    "clientId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "ownerUserId" UUID,
    "redirectUris" TEXT[],
    "grantTypes" "AgentClientGrantType"[],
    "secretHash" TEXT,
    "state" "AgentClientState" NOT NULL DEFAULT 'PENDING',
    "createdVia" "AgentClientCreatedVia" NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "agent_clients_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "agent_grants" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "agentClientId" UUID NOT NULL,
    "scopes" "AgentScope"[],
    "pathPatterns" TEXT[],
    "allowRequestsFromEditors" BOOLEAN NOT NULL DEFAULT false,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "lastUsedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "state" "AgentGrantState" NOT NULL DEFAULT 'ACTIVE',
    "pauseReason" "AgentGrantPauseReason",
    "pausedAt" TIMESTAMP(3),
    "revokedReason" "AgentGrantRevokedReason",
    "quotas" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "agent_grants_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "agent_grant_projects" (
    "grantId" UUID NOT NULL,
    "projectId" UUID NOT NULL,
    "removedAt" TIMESTAMP(3),
    "removedReason" "AgentGrantProjectRemovedReason",
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "agent_grant_projects_pkey" PRIMARY KEY ("grantId","projectId")
);

-- CreateTable
CREATE TABLE "agent_authorization_codes" (
    "id" UUID NOT NULL,
    "codeHash" TEXT NOT NULL,
    "agentClientId" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "grantId" UUID,
    "requested" JSONB NOT NULL,
    "redirectUri" TEXT NOT NULL,
    "codeChallenge" TEXT NOT NULL,
    "dpopJkt" TEXT,
    "resource" "AgentTokenAudience" NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "usedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "agent_authorization_codes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "agent_device_authorizations" (
    "id" UUID NOT NULL,
    "deviceCodeHash" TEXT NOT NULL,
    "userCodeHash" TEXT NOT NULL,
    "agentClientId" UUID NOT NULL,
    "requested" JSONB NOT NULL,
    "state" "AgentDeviceAuthorizationState" NOT NULL DEFAULT 'PENDING',
    "approvedGrantId" UUID,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "lastPolledAt" TIMESTAMP(3),
    "interval" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "agent_device_authorizations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "device_code_attempts" (
    "id" UUID NOT NULL,
    "key" TEXT NOT NULL,
    "windowStart" TIMESTAMP(3) NOT NULL,
    "count" INTEGER NOT NULL DEFAULT 0,
    "lockedUntil" TIMESTAMP(3),
    "expiresAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "device_code_attempts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "agent_tokens" (
    "id" UUID NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "grantId" UUID NOT NULL,
    "kind" "AgentTokenKind" NOT NULL,
    "audience" "AgentTokenAudience" NOT NULL,
    "jkt" TEXT NOT NULL,
    "familyId" UUID NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "usedAt" TIMESTAMP(3),
    "subjectTokenId" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "agent_tokens_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "dpop_proof_replays" (
    "jti" TEXT NOT NULL,
    "jkt" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "dpop_proof_replays_pkey" PRIMARY KEY ("jti","jkt")
);

-- CreateTable
CREATE TABLE "agent_consent_decisions" (
    "requestHash" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "agent_consent_decisions_pkey" PRIMARY KEY ("requestHash")
);

-- CreateTable
CREATE TABLE "project_agent_policies" (
    "projectId" UUID NOT NULL,
    "mode" "ProjectAgentPolicyMode" NOT NULL DEFAULT 'DISABLED',
    "allowDirectEdits" BOOLEAN NOT NULL DEFAULT false,
    "allowNewFiles" BOOLEAN NOT NULL DEFAULT true,
    "allowGitCommits" BOOLEAN NOT NULL DEFAULT false,
    "allowPushRequests" BOOLEAN NOT NULL DEFAULT false,
    "deleteMove" "ProjectAgentDeleteMove" NOT NULL DEFAULT 'WITH_APPROVAL',
    "deletionThresholdPercent" INTEGER NOT NULL DEFAULT 20,
    "deletionThresholdChars" INTEGER NOT NULL DEFAULT 2000,
    "allowedClientIds" JSONB,
    "updatedById" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "project_agent_policies_pkey" PRIMARY KEY ("projectId")
);

-- CreateTable
CREATE TABLE "proposals" (
    "id" UUID NOT NULL,
    "projectId" UUID NOT NULL,
    "grantId" UUID,
    "authorUserId" UUID,
    "title" TEXT NOT NULL,
    "rationale" TEXT NOT NULL,
    "answersThreadId" UUID,
    "requestedById" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "proposals_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "review_mentions" (
    "id" UUID NOT NULL,
    "commentId" UUID NOT NULL,
    "targetUserId" UUID,
    "targetGrantId" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "review_mentions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "agent_requests" (
    "id" UUID NOT NULL,
    "commentId" UUID NOT NULL,
    "grantId" UUID NOT NULL,
    "requestedById" UUID NOT NULL,
    "delivered" BOOLEAN NOT NULL,
    "notDeliveredReason" "AgentRequestNotDeliveredReason",
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "agent_requests_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "pending_actions" (
    "id" UUID NOT NULL,
    "projectId" UUID NOT NULL,
    "grantId" UUID NOT NULL,
    "requestedById" UUID,
    "kind" "PendingActionKind" NOT NULL,
    "payload" JSONB NOT NULL,
    "effects" JSONB NOT NULL,
    "storedBytes" INTEGER NOT NULL,
    "state" "PendingActionState" NOT NULL DEFAULT 'PENDING',
    "decidedById" UUID,
    "decidedAt" TIMESTAMP(3),
    "failureReason" TEXT,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "pending_actions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "staged_assets" (
    "id" UUID NOT NULL,
    "projectId" UUID NOT NULL,
    "grantId" UUID NOT NULL,
    "mimeType" TEXT NOT NULL,
    "sizeBytes" BIGINT NOT NULL,
    "sha256" TEXT NOT NULL,
    "storageKey" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "staged_assets_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "agent_edit_sessions" (
    "id" UUID NOT NULL,
    "grantId" UUID NOT NULL,
    "projectId" UUID NOT NULL,
    "fileNodeIds" UUID[],
    "lastSeen" JSONB NOT NULL,
    "activity" "AgentActivity" NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "closedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "agent_edit_sessions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "agent_edit_intents" (
    "id" UUID NOT NULL,
    "projectId" UUID,
    "userId" UUID,
    "action" TEXT NOT NULL,
    "resourceType" TEXT NOT NULL,
    "resourceId" TEXT NOT NULL,
    "startedAt" TIMESTAMP(3) NOT NULL,
    "metadata" JSONB NOT NULL,

    CONSTRAINT "agent_edit_intents_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "agent_change_markers" (
    "id" UUID NOT NULL,
    "documentId" UUID NOT NULL,
    "anchorRelPos" BYTEA NOT NULL,
    "grantId" UUID NOT NULL,
    "agentName" TEXT NOT NULL,
    "userId" UUID NOT NULL,
    "appliedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "agent_change_markers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "agent_usage_days" (
    "grantId" UUID NOT NULL,
    "day" DATE NOT NULL,
    "edits" INTEGER NOT NULL DEFAULT 0,
    "inFlight" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "agent_usage_days_pkey" PRIMARY KEY ("grantId","day")
);

-- CreateTable
CREATE TABLE "notifications" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "kind" "NotificationKind" NOT NULL,
    "projectId" UUID,
    "subjectType" TEXT NOT NULL,
    "subjectId" TEXT NOT NULL,
    "text" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "readAt" TIMESTAMP(3),

    CONSTRAINT "notifications_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "User_email_key" ON "User"("email");

-- CreateIndex
CREATE INDEX "FileNode_projectId_idx" ON "FileNode"("projectId");

-- CreateIndex
CREATE INDEX "FileNode_parentId_idx" ON "FileNode"("parentId");

-- CreateIndex
CREATE UNIQUE INDEX "FileNode_projectId_path_key" ON "FileNode"("projectId", "path");

-- CreateIndex
CREATE UNIQUE INDEX "Document_fileNodeId_key" ON "Document"("fileNodeId");

-- CreateIndex
CREATE INDEX "collaboration_sessions_projectId_idx" ON "collaboration_sessions"("projectId");

-- CreateIndex
CREATE INDEX "collaboration_sessions_documentId_idx" ON "collaboration_sessions"("documentId");

-- CreateIndex
CREATE UNIQUE INDEX "collaboration_sessions_projectId_documentId_key" ON "collaboration_sessions"("projectId", "documentId");

-- CreateIndex
CREATE UNIQUE INDEX "GitRepository_projectId_key" ON "GitRepository"("projectId");

-- CreateIndex
CREATE UNIQUE INDEX "GitRepositoryWebhook_gitRepositoryId_key" ON "GitRepositoryWebhook"("gitRepositoryId");

-- CreateIndex
CREATE UNIQUE INDEX "GitRepositoryWebhook_projectId_key" ON "GitRepositoryWebhook"("projectId");

-- CreateIndex
CREATE INDEX "GitWebhookDeregistration_nextAttemptAt_idx" ON "GitWebhookDeregistration"("nextAttemptAt");

-- CreateIndex
CREATE UNIQUE INDEX "GitCredential_projectId_key" ON "GitCredential"("projectId");

-- CreateIndex
CREATE INDEX "GitOperation_projectId_idx" ON "GitOperation"("projectId");

-- CreateIndex
CREATE INDEX "ProjectContentWrite_projectId_idx" ON "ProjectContentWrite"("projectId");

-- Enforces "at most one active GitOperation per project" (single-flight guard + write-lock) at the
-- database level: a partial UNIQUE index on projectId, scoped to the non-terminal states. Prisma
-- 7.9's schema DSL cannot express a partial UNIQUE index (`@@index(..., where: ...)` needs the
-- unreleased "partialIndexes" preview feature and only produces a non-unique filtered index; adding
-- `unique: true` alongside `where` is rejected by the CLI), so this is hand-authored raw SQL rather
-- than something `prisma migrate dev` could have generated from the schema.
--
-- The identical statement was previously captured (unapplied) at
-- packages/infrastructure/src/persistence/git/git-operation-active-op-unique-index.sql pending
-- authorization to add a migration for this feature; see the comment on the `GitOperation` model in
-- packages/db/prisma/schema.prisma.
CREATE UNIQUE INDEX IF NOT EXISTS "GitOperation_one_active_per_project"
  ON "GitOperation" ("projectId")
  WHERE "state" IN ('QUEUED', 'RUNNING', 'AWAITING_CONFLICT');

-- CreateIndex
CREATE INDEX "GitConflict_operationId_idx" ON "GitConflict"("operationId");

-- CreateIndex
CREATE INDEX "AuditLog_projectId_idx" ON "AuditLog"("projectId");

-- CreateIndex
CREATE INDEX "AuditLog_userId_idx" ON "AuditLog"("userId");

-- CreateIndex
CREATE INDEX "AuditLog_timestamp_userId_action_idx" ON "AuditLog"("timestamp" DESC, "userId", "action");

-- CreateIndex
CREATE INDEX "AuthAttemptTelemetry_windowStart_idx" ON "AuthAttemptTelemetry"("windowStart");

-- CreateIndex
CREATE INDEX "AuthAttemptTelemetry_eventType_identifier_idx" ON "AuthAttemptTelemetry"("eventType", "identifier");

-- CreateIndex
CREATE INDEX "AuthAttemptTelemetry_eventType_ipAddress_windowStart_idx" ON "AuthAttemptTelemetry"("eventType", "ipAddress", "windowStart");

-- CreateIndex
CREATE UNIQUE INDEX "AuthAttemptTelemetry_eventType_identifier_ipAddress_windowS_key" ON "AuthAttemptTelemetry"("eventType", "identifier", "ipAddress", "windowStart");

-- CreateIndex
CREATE UNIQUE INDEX "Session_sid_key" ON "Session"("sid");

-- CreateIndex
CREATE INDEX "Session_userId_idx" ON "Session"("userId");

-- CreateIndex
CREATE INDEX "Session_expiresAt_idx" ON "Session"("expiresAt");

-- CreateIndex
CREATE UNIQUE INDEX "PasswordResetToken_tokenHash_key" ON "PasswordResetToken"("tokenHash");

-- CreateIndex
CREATE INDEX "PasswordResetToken_userId_idx" ON "PasswordResetToken"("userId");

-- CreateIndex
CREATE INDEX "PasswordResetToken_expiresAt_idx" ON "PasswordResetToken"("expiresAt");

-- CreateIndex
CREATE UNIQUE INDEX "EmailChangeToken_tokenHash_key" ON "EmailChangeToken"("tokenHash");

-- CreateIndex
CREATE INDEX "EmailChangeToken_userId_idx" ON "EmailChangeToken"("userId");

-- CreateIndex
CREATE INDEX "EmailChangeToken_expiresAt_idx" ON "EmailChangeToken"("expiresAt");

-- CreateIndex
CREATE UNIQUE INDEX "UserInvitation_tokenHash_key" ON "UserInvitation"("tokenHash");

-- CreateIndex
CREATE INDEX "UserInvitation_recipientEmail_idx" ON "UserInvitation"("recipientEmail");

-- CreateIndex
CREATE INDEX "UserInvitation_expiresAt_idx" ON "UserInvitation"("expiresAt");

-- CreateIndex
CREATE UNIQUE INDEX "EmailVerificationToken_tokenHash_key" ON "EmailVerificationToken"("tokenHash");

-- CreateIndex
CREATE INDEX "EmailVerificationToken_userId_idx" ON "EmailVerificationToken"("userId");

-- CreateIndex
CREATE INDEX "EmailVerificationToken_expiresAt_idx" ON "EmailVerificationToken"("expiresAt");

-- CreateIndex
CREATE UNIQUE INDEX "UserKeyBinding_userId_action_key" ON "UserKeyBinding"("userId", "action");

-- CreateIndex
CREATE UNIQUE INDEX "editor_preferences_userId_key" ON "editor_preferences"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "project_render_configs_projectId_key" ON "project_render_configs"("projectId");

-- CreateIndex
CREATE INDEX "project_dictionary_terms_projectId_idx" ON "project_dictionary_terms"("projectId");

-- CreateIndex
CREATE UNIQUE INDEX "project_dictionary_terms_projectId_term_key" ON "project_dictionary_terms"("projectId", "term");

-- CreateIndex
CREATE UNIQUE INDEX "ignored_lints_userId_documentId_key" ON "ignored_lints"("userId", "documentId");

-- CreateIndex
CREATE INDEX "review_comments_projectId_idx" ON "review_comments"("projectId");

-- CreateIndex
CREATE INDEX "review_comments_documentId_idx" ON "review_comments"("documentId");

-- CreateIndex
CREATE INDEX "review_comments_parentId_idx" ON "review_comments"("parentId");

-- CreateIndex
CREATE INDEX "review_comments_assigneeId_status_idx" ON "review_comments"("assigneeId", "status");

-- CreateIndex
CREATE INDEX "review_comments_documentId_resolvedAt_idx" ON "review_comments"("documentId", "resolvedAt");

-- CreateIndex
CREATE INDEX "review_reactions_reviewCommentId_idx" ON "review_reactions"("reviewCommentId");

-- CreateIndex
CREATE UNIQUE INDEX "review_reactions_reviewCommentId_userId_emoji_key" ON "review_reactions"("reviewCommentId", "userId", "emoji");

-- CreateIndex
CREATE INDEX "review_comments_proposalId_idx" ON "review_comments"("proposalId");

-- CreateIndex
CREATE INDEX "review_comments_grantId_outcome_idx" ON "review_comments"("grantId", "outcome");

-- CreateIndex
CREATE INDEX "review_comments_answersThreadId_idx" ON "review_comments"("answersThreadId");

-- CreateIndex
CREATE INDEX "review_comments_assigneeGrantId_idx" ON "review_comments"("assigneeGrantId");

-- CreateIndex
CREATE UNIQUE INDEX "agent_clients_clientId_key" ON "agent_clients"("clientId");

-- CreateIndex
CREATE INDEX "agent_clients_state_idx" ON "agent_clients"("state");

-- CreateIndex
CREATE INDEX "agent_grants_userId_state_idx" ON "agent_grants"("userId", "state");

-- CreateIndex
CREATE INDEX "agent_grants_agentClientId_idx" ON "agent_grants"("agentClientId");

-- CreateIndex
CREATE INDEX "agent_grants_state_expiresAt_idx" ON "agent_grants"("state", "expiresAt");

-- CreateIndex
CREATE INDEX "agent_grants_state_lastUsedAt_idx" ON "agent_grants"("state", "lastUsedAt");

-- CreateIndex
CREATE INDEX "agent_grant_projects_projectId_idx" ON "agent_grant_projects"("projectId");

-- CreateIndex
CREATE UNIQUE INDEX "agent_authorization_codes_codeHash_key" ON "agent_authorization_codes"("codeHash");

-- CreateIndex
CREATE INDEX "agent_authorization_codes_expiresAt_idx" ON "agent_authorization_codes"("expiresAt");

-- CreateIndex
CREATE UNIQUE INDEX "agent_device_authorizations_deviceCodeHash_key" ON "agent_device_authorizations"("deviceCodeHash");

-- CreateIndex
CREATE UNIQUE INDEX "agent_device_authorizations_userCodeHash_key" ON "agent_device_authorizations"("userCodeHash");

-- CreateIndex
CREATE INDEX "agent_device_authorizations_expiresAt_idx" ON "agent_device_authorizations"("expiresAt");

-- CreateIndex
CREATE INDEX "device_code_attempts_expiresAt_idx" ON "device_code_attempts"("expiresAt");

-- CreateIndex
CREATE UNIQUE INDEX "device_code_attempts_key_windowStart_key" ON "device_code_attempts"("key", "windowStart");

-- CreateIndex
CREATE UNIQUE INDEX "agent_tokens_tokenHash_key" ON "agent_tokens"("tokenHash");

-- CreateIndex
CREATE INDEX "agent_tokens_grantId_idx" ON "agent_tokens"("grantId");

-- CreateIndex
CREATE INDEX "agent_tokens_familyId_idx" ON "agent_tokens"("familyId");

-- CreateIndex
CREATE INDEX "agent_tokens_expiresAt_idx" ON "agent_tokens"("expiresAt");

-- CreateIndex
CREATE INDEX "agent_tokens_subjectTokenId_idx" ON "agent_tokens"("subjectTokenId");

-- CreateIndex
CREATE INDEX "dpop_proof_replays_expiresAt_idx" ON "dpop_proof_replays"("expiresAt");

-- CreateIndex
CREATE INDEX "agent_consent_decisions_expiresAt_idx" ON "agent_consent_decisions"("expiresAt");

-- CreateIndex
CREATE INDEX "proposals_projectId_idx" ON "proposals"("projectId");

-- CreateIndex
CREATE INDEX "proposals_grantId_idx" ON "proposals"("grantId");

-- CreateIndex
CREATE INDEX "review_mentions_commentId_idx" ON "review_mentions"("commentId");

-- CreateIndex
CREATE INDEX "review_mentions_targetUserId_idx" ON "review_mentions"("targetUserId");

-- CreateIndex
CREATE INDEX "review_mentions_targetGrantId_idx" ON "review_mentions"("targetGrantId");

-- CreateIndex
CREATE INDEX "agent_requests_grantId_createdAt_idx" ON "agent_requests"("grantId", "createdAt");

-- CreateIndex
CREATE INDEX "agent_requests_commentId_idx" ON "agent_requests"("commentId");

-- CreateIndex
CREATE INDEX "pending_actions_projectId_state_idx" ON "pending_actions"("projectId", "state");

-- CreateIndex
CREATE INDEX "pending_actions_grantId_idx" ON "pending_actions"("grantId");

-- CreateIndex
CREATE INDEX "pending_actions_state_expiresAt_idx" ON "pending_actions"("state", "expiresAt");

-- CreateIndex
CREATE UNIQUE INDEX "staged_assets_storageKey_key" ON "staged_assets"("storageKey");

-- CreateIndex
CREATE INDEX "staged_assets_projectId_idx" ON "staged_assets"("projectId");

-- CreateIndex
CREATE INDEX "staged_assets_expiresAt_idx" ON "staged_assets"("expiresAt");

-- CreateIndex
CREATE INDEX "agent_edit_sessions_grantId_idx" ON "agent_edit_sessions"("grantId");

-- CreateIndex
CREATE INDEX "agent_edit_sessions_projectId_idx" ON "agent_edit_sessions"("projectId");

-- CreateIndex
CREATE INDEX "agent_edit_sessions_expiresAt_idx" ON "agent_edit_sessions"("expiresAt");

-- CreateIndex
CREATE INDEX "agent_edit_intents_startedAt_idx" ON "agent_edit_intents"("startedAt");

-- CreateIndex
CREATE INDEX "agent_change_markers_documentId_idx" ON "agent_change_markers"("documentId");

-- CreateIndex
CREATE INDEX "agent_change_markers_appliedAt_idx" ON "agent_change_markers"("appliedAt");

-- CreateIndex
CREATE INDEX "notifications_userId_readAt_idx" ON "notifications"("userId", "readAt");

-- CreateIndex
CREATE INDEX "notifications_userId_createdAt_idx" ON "notifications"("userId", "createdAt");

-- AddForeignKey
ALTER TABLE "Project" ADD CONSTRAINT "Project_mainFileNodeId_fkey" FOREIGN KEY ("mainFileNodeId") REFERENCES "FileNode"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProjectMember" ADD CONSTRAINT "ProjectMember_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProjectMember" ADD CONSTRAINT "ProjectMember_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FileNode" ADD CONSTRAINT "FileNode_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FileNode" ADD CONSTRAINT "FileNode_parentId_fkey" FOREIGN KEY ("parentId") REFERENCES "FileNode"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Document" ADD CONSTRAINT "Document_fileNodeId_fkey" FOREIGN KEY ("fileNodeId") REFERENCES "FileNode"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "collaboration_sessions" ADD CONSTRAINT "collaboration_sessions_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "collaboration_sessions" ADD CONSTRAINT "collaboration_sessions_documentId_fkey" FOREIGN KEY ("documentId") REFERENCES "Document"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "assets" ADD CONSTRAINT "assets_id_fkey" FOREIGN KEY ("id") REFERENCES "FileNode"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Template" ADD CONSTRAINT "Template_sourceProjectId_fkey" FOREIGN KEY ("sourceProjectId") REFERENCES "Project"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GitRepository" ADD CONSTRAINT "GitRepository_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GitRepositoryWebhook" ADD CONSTRAINT "GitRepositoryWebhook_gitRepositoryId_fkey" FOREIGN KEY ("gitRepositoryId") REFERENCES "GitRepository"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GitCredential" ADD CONSTRAINT "GitCredential_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GitOperation" ADD CONSTRAINT "GitOperation_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GitConflict" ADD CONSTRAINT "GitConflict_operationId_fkey" FOREIGN KEY ("operationId") REFERENCES "GitOperation"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GitProjectLock" ADD CONSTRAINT "GitProjectLock_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProjectContentWrite" ADD CONSTRAINT "ProjectContentWrite_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AuditLog" ADD CONSTRAINT "AuditLog_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AuditLog" ADD CONSTRAINT "AuditLog_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Session" ADD CONSTRAINT "Session_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PasswordResetToken" ADD CONSTRAINT "PasswordResetToken_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EmailChangeToken" ADD CONSTRAINT "EmailChangeToken_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "UserInvitation" ADD CONSTRAINT "UserInvitation_invitedByUserId_fkey" FOREIGN KEY ("invitedByUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EmailVerificationToken" ADD CONSTRAINT "EmailVerificationToken_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "UserKeyBinding" ADD CONSTRAINT "UserKeyBinding_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "editor_preferences" ADD CONSTRAINT "editor_preferences_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "project_render_configs" ADD CONSTRAINT "project_render_configs_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "project_dictionary_terms" ADD CONSTRAINT "project_dictionary_terms_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ignored_lints" ADD CONSTRAINT "ignored_lints_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ignored_lints" ADD CONSTRAINT "ignored_lints_documentId_fkey" FOREIGN KEY ("documentId") REFERENCES "FileNode"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "review_comments" ADD CONSTRAINT "review_comments_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "review_comments" ADD CONSTRAINT "review_comments_documentId_fkey" FOREIGN KEY ("documentId") REFERENCES "Document"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "review_comments" ADD CONSTRAINT "review_comments_parentId_fkey" FOREIGN KEY ("parentId") REFERENCES "review_comments"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "review_comments" ADD CONSTRAINT "review_comments_authorId_fkey" FOREIGN KEY ("authorId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "review_comments" ADD CONSTRAINT "review_comments_assigneeId_fkey" FOREIGN KEY ("assigneeId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "review_comments" ADD CONSTRAINT "review_comments_resolvedById_fkey" FOREIGN KEY ("resolvedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "review_reactions" ADD CONSTRAINT "review_reactions_reviewCommentId_fkey" FOREIGN KEY ("reviewCommentId") REFERENCES "review_comments"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "review_reactions" ADD CONSTRAINT "review_reactions_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "review_comments" ADD CONSTRAINT "review_comments_assigneeGrantId_fkey" FOREIGN KEY ("assigneeGrantId") REFERENCES "agent_grants"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "review_comments" ADD CONSTRAINT "review_comments_suggestionAssetId_fkey" FOREIGN KEY ("suggestionAssetId") REFERENCES "staged_assets"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "review_comments" ADD CONSTRAINT "review_comments_targetFileNodeId_fkey" FOREIGN KEY ("targetFileNodeId") REFERENCES "FileNode"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "review_comments" ADD CONSTRAINT "review_comments_proposalId_fkey" FOREIGN KEY ("proposalId") REFERENCES "proposals"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "review_comments" ADD CONSTRAINT "review_comments_grantId_fkey" FOREIGN KEY ("grantId") REFERENCES "agent_grants"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "review_comments" ADD CONSTRAINT "review_comments_answersThreadId_fkey" FOREIGN KEY ("answersThreadId") REFERENCES "review_comments"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "review_comments" ADD CONSTRAINT "review_comments_requestedById_fkey" FOREIGN KEY ("requestedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "agent_clients" ADD CONSTRAINT "agent_clients_ownerUserId_fkey" FOREIGN KEY ("ownerUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "agent_grants" ADD CONSTRAINT "agent_grants_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "agent_grants" ADD CONSTRAINT "agent_grants_agentClientId_fkey" FOREIGN KEY ("agentClientId") REFERENCES "agent_clients"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "agent_grant_projects" ADD CONSTRAINT "agent_grant_projects_grantId_fkey" FOREIGN KEY ("grantId") REFERENCES "agent_grants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "agent_grant_projects" ADD CONSTRAINT "agent_grant_projects_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "agent_authorization_codes" ADD CONSTRAINT "agent_authorization_codes_agentClientId_fkey" FOREIGN KEY ("agentClientId") REFERENCES "agent_clients"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "agent_authorization_codes" ADD CONSTRAINT "agent_authorization_codes_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "agent_authorization_codes" ADD CONSTRAINT "agent_authorization_codes_grantId_fkey" FOREIGN KEY ("grantId") REFERENCES "agent_grants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "agent_device_authorizations" ADD CONSTRAINT "agent_device_authorizations_agentClientId_fkey" FOREIGN KEY ("agentClientId") REFERENCES "agent_clients"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "agent_device_authorizations" ADD CONSTRAINT "agent_device_authorizations_approvedGrantId_fkey" FOREIGN KEY ("approvedGrantId") REFERENCES "agent_grants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "agent_tokens" ADD CONSTRAINT "agent_tokens_grantId_fkey" FOREIGN KEY ("grantId") REFERENCES "agent_grants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "agent_tokens" ADD CONSTRAINT "agent_tokens_subjectTokenId_fkey" FOREIGN KEY ("subjectTokenId") REFERENCES "agent_tokens"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "project_agent_policies" ADD CONSTRAINT "project_agent_policies_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "project_agent_policies" ADD CONSTRAINT "project_agent_policies_updatedById_fkey" FOREIGN KEY ("updatedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "proposals" ADD CONSTRAINT "proposals_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "proposals" ADD CONSTRAINT "proposals_grantId_fkey" FOREIGN KEY ("grantId") REFERENCES "agent_grants"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "proposals" ADD CONSTRAINT "proposals_authorUserId_fkey" FOREIGN KEY ("authorUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "proposals" ADD CONSTRAINT "proposals_requestedById_fkey" FOREIGN KEY ("requestedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "review_mentions" ADD CONSTRAINT "review_mentions_commentId_fkey" FOREIGN KEY ("commentId") REFERENCES "review_comments"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "review_mentions" ADD CONSTRAINT "review_mentions_targetUserId_fkey" FOREIGN KEY ("targetUserId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "review_mentions" ADD CONSTRAINT "review_mentions_targetGrantId_fkey" FOREIGN KEY ("targetGrantId") REFERENCES "agent_grants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "agent_requests" ADD CONSTRAINT "agent_requests_commentId_fkey" FOREIGN KEY ("commentId") REFERENCES "review_comments"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "agent_requests" ADD CONSTRAINT "agent_requests_grantId_fkey" FOREIGN KEY ("grantId") REFERENCES "agent_grants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "agent_requests" ADD CONSTRAINT "agent_requests_requestedById_fkey" FOREIGN KEY ("requestedById") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pending_actions" ADD CONSTRAINT "pending_actions_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pending_actions" ADD CONSTRAINT "pending_actions_grantId_fkey" FOREIGN KEY ("grantId") REFERENCES "agent_grants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pending_actions" ADD CONSTRAINT "pending_actions_requestedById_fkey" FOREIGN KEY ("requestedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pending_actions" ADD CONSTRAINT "pending_actions_decidedById_fkey" FOREIGN KEY ("decidedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "staged_assets" ADD CONSTRAINT "staged_assets_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "staged_assets" ADD CONSTRAINT "staged_assets_grantId_fkey" FOREIGN KEY ("grantId") REFERENCES "agent_grants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "agent_edit_sessions" ADD CONSTRAINT "agent_edit_sessions_grantId_fkey" FOREIGN KEY ("grantId") REFERENCES "agent_grants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "agent_edit_sessions" ADD CONSTRAINT "agent_edit_sessions_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "agent_edit_intents" ADD CONSTRAINT "agent_edit_intents_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "agent_edit_intents" ADD CONSTRAINT "agent_edit_intents_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "agent_change_markers" ADD CONSTRAINT "agent_change_markers_documentId_fkey" FOREIGN KEY ("documentId") REFERENCES "Document"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "agent_change_markers" ADD CONSTRAINT "agent_change_markers_grantId_fkey" FOREIGN KEY ("grantId") REFERENCES "agent_grants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "agent_change_markers" ADD CONSTRAINT "agent_change_markers_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "agent_usage_days" ADD CONSTRAINT "agent_usage_days_grantId_fkey" FOREIGN KEY ("grantId") REFERENCES "agent_grants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

