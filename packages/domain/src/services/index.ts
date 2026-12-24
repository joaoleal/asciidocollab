/** @file Barrel re-exports for domain services (interfaces + pure domain-service modules). */
// The reference/symbol extraction + include-graph engine now lives in the zero-dependency
// `@asciidocollab/asciidoc-core` leaf (imported directly by both the server and the editor); it is no
// longer re-exported through the domain barrel.
// Centralized include/image target resolution (attribute substitution + imagesdir + sandbox).
export {
  substitutePathAttributes,
  imagesDirectory,
  resolveIncludeTarget,
  resolveImageTarget,
} from './asciidoc-path';
// How a file's line endings are kept apart from the text people edit; the collaboration server needs it.
export { restoreLineEndings, usualLineEnding, withUnixLineEndings, type LineEnding } from '@asciidocollab/asciidoc-core';
export type { PasswordHasher } from './password-hasher';
export type { BreachChecker } from './breach-checker';
export type { EmailSender } from './email-sender';
export type { TokenGenerator, PasswordResetTokenData } from './token-generator';
export type { CommonPasswordChecker } from './common-password-checker';
export type { PasswordResetNotifier } from './password-reset-notifier';
export type { EmailChangeNotifier } from './email-change-notifier';
export type { RegistrationInvitationNotifier } from './registration-invitation-notifier';
export type { EmailVerificationNotifier } from './email-verification-notifier';
export {
  InstanceAgentSettings,
  SETTING_AGENTS_MODE,
  SETTING_AGENTS_CLIENT_SELF_REGISTRATION,
  SETTING_AGENTS_DEFAULTS,
  type AgentInstanceDefaults,
} from './instance-agent-settings';
export {
  AgentAuthorizer,
  type AgentAuthorization,
  type AgentAuthorizationAllowed,
  type AgentAuthorizationOptions,
  type AgentAuthorizerDependencies,
  type AgentPrincipal,
} from './agent-authorizer';
export { GitWriteGuard } from './git-write-guard';
export { AgentPolicyGitFallback, type AgentPolicyGitFallbackDependencies } from './agent-policy-git-fallback';
export {
  EndAgentGrant,
  type EndAgentGrantDependencies,
  type EndAgentGrantOptions,
} from './end-agent-grant';
export { StopAgentWork, type StopAgentWorkDependencies } from './stop-agent-work';
export {
  AGENT_CREDENTIAL_BYTES,
  newCredential,
  hashCredential,
  constantTimeEquals,
  secretMatches,
  isPkceVerifier,
  isSha256Base64url,
  pkceMatches,
} from './agent-credentials';
export { CLIENT_PAGE_MAX_RETURN_ADDRESSES, readClientMetadata } from './client-metadata';
export { AGENT_ACTIVITY_REANNOUNCE_MS, AgentActivityNews } from './agent-activity-news';
export { isRecentlyReauthenticated, REAUTHENTICATION_WINDOW_MS } from './recent-reauthentication';
