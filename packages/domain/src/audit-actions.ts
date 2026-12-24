/**
 * @file Named audit action-type identifiers for events added by the audit-log
 * coverage feature (025). Centralized so new actions are not magic strings.
 * Existing inline action strings (e.g. 'project.created') are left in place.
 */

// Authentication & account events
export const AUDIT_AUTH_SIGNED_IN = 'auth.signed_in';
export const AUDIT_AUTH_SIGNED_OUT = 'auth.signed_out';
export const AUDIT_AUTH_REAUTHENTICATED = 'auth.reauthenticated';
export const AUDIT_AUTH_REGISTERED = 'auth.registered';
export const AUDIT_AUTH_PASSWORD_CHANGED = 'auth.password_changed';
export const AUDIT_AUTH_PASSWORD_RESET = 'auth.password_reset';
export const AUDIT_AUTH_EMAIL_CHANGED = 'auth.email_changed';

// File & folder lifecycle events
export const AUDIT_FILE_CREATED = 'file.created';
export const AUDIT_FOLDER_CREATED = 'folder.created';
export const AUDIT_FILE_UPLOADED = 'file.uploaded';
export const AUDIT_FILE_REPLACED = 'file.replaced';
export const AUDIT_FILE_SAVED = 'file.saved';
export const AUDIT_FILE_MOVED = 'file.moved';
export const AUDIT_FILE_RENAMED = 'file.renamed';
export const AUDIT_SYMBOL_RENAMED = 'symbol.renamed';
export const AUDIT_PROJECT_CONTENT_REPLACED = 'project.content_replaced';
export const AUDIT_PROJECT_RENDER_CONFIG_UPDATED = 'project.render_config_updated';
export const AUDIT_DICTIONARY_TERM_ADDED = 'grammar.dictionary_term_added';
export const AUDIT_DICTIONARY_TERM_REMOVED = 'grammar.dictionary_term_removed';
export const AUDIT_GRAMMAR_SETTINGS_UPDATED = 'grammar.settings_updated';

// Project cloning events
export const AUDIT_PROJECT_CLONED = 'project.cloned';
export const AUDIT_PROJECT_CLONE_REQUESTED = 'project.clone_requested';

// Authorization events
export const AUDIT_AUTHZ_DENIED = 'authz.denied';

// Review comment & task events (feature 038)
export const AUDIT_REVIEW_ITEM_CREATED = 'review.item_created';
export const AUDIT_REVIEW_EDITED = 'review.edited';
export const AUDIT_REVIEW_REPLIED = 'review.replied';
export const AUDIT_REVIEW_RESOLVED = 'review.resolved';
export const AUDIT_REVIEW_REOPENED = 'review.reopened';
export const AUDIT_REVIEW_CONVERTED = 'review.converted';
export const AUDIT_REVIEW_ASSIGNED = 'review.assigned';
export const AUDIT_REVIEW_STATUS_CHANGED = 'review.status_changed';
export const AUDIT_REVIEW_REANCHORED = 'review.reanchored';
export const AUDIT_REVIEW_ITEM_DELETED = 'review.item_deleted';
export const AUDIT_REVIEW_DOCUMENT_CLEARED = 'review.document_cleared';
export const AUDIT_REVIEW_PROJECT_CLEARED = 'review.project_cleared';

// Git operation terminal outcomes, recorded by the git-worker run loop
export const AUDIT_GIT_OPERATION_SUCCEEDED = 'git.operation_succeeded';
export const AUDIT_GIT_OPERATION_FAILED = 'git.operation_failed';
export const AUDIT_GIT_OPERATION_ABORTED = 'git.operation_aborted';

// Git repository connection lifecycle
export const AUDIT_GIT_REPOSITORY_CONNECTED = 'git.repository_connected';
export const AUDIT_GIT_REPOSITORY_DISCONNECTED = 'git.repository_disconnected';
export const AUDIT_GIT_REPOSITORY_REATTACHED = 'git.repository_reattached';

// Per-file conflict resolution
export const AUDIT_GIT_CONFLICT_RESOLVED = 'git.conflict_resolved';

// Completing (all conflicts resolved) or undoing a conflicted/clean pull
export const AUDIT_GIT_CONFLICTS_RESOLVED = 'git.conflicts_resolved';
export const AUDIT_GIT_PULL_UNDONE = 'git.pull_undone';

// A clean pull landed, but the reconciler hit drift it had to auto-repair or (folder-occupied path)
// drop — recorded so the user, who has no log access, can see which paths were affected and recover.
export const AUDIT_GIT_PULL_PARTIALLY_APPLIED = 'git.pull_partially_applied';

// The same drift surfaced while landing a clean branch switch's change-set (the switch counterpart to
// `git.pull_partially_applied`), recorded only when the reconciler reported at least one anomaly.
export const AUDIT_GIT_BRANCH_SWITCH_PARTIALLY_APPLIED = 'git.branch_switch_partially_applied';

// Project-level maintainer-editable git-ignore patterns
export const AUDIT_PROJECT_GIT_IGNORE_PATTERNS_UPDATED = 'project.git_ignore_patterns_updated';

// Short, synchronous mutating git actions (commit/amend/discard/stage/branch/credential)
export const AUDIT_GIT_CHANGES_COMMITTED = 'git.changes_committed';
export const AUDIT_GIT_COMMIT_AMENDED = 'git.commit_amended';
export const AUDIT_GIT_CHANGES_DISCARDED = 'git.changes_discarded';
export const AUDIT_GIT_CHANGES_STAGED = 'git.changes_staged';
export const AUDIT_GIT_CHANGES_UNSTAGED = 'git.changes_unstaged';
export const AUDIT_GIT_BRANCH_CREATED = 'git.branch_created';
export const AUDIT_GIT_CREDENTIAL_ROTATED = 'git.credential_rotated';

// Delegated agents: grants, credentials, actions and the settings that govern them. Agent actions carry
// `metadata { via, grantId, clientId, agentName, requestedById? }`; refusals are also written through
// `recordAuthorizationDenial`.
export const AUDIT_AGENT_GRANT_CREATED = 'agent.grant_created';
export const AUDIT_AGENT_CONSENT_DENIED = 'agent.consent_denied';
export const AUDIT_AGENT_ACCESS_CHANGED = 'agent.access_changed';
export const AUDIT_AGENT_GRANT_REQUESTERS_CHANGED = 'agent.grant_requesters_changed';
export const AUDIT_AGENT_GRANT_PAUSED = 'agent.grant_paused';
export const AUDIT_AGENT_GRANT_RESUMED = 'agent.grant_resumed';
export const AUDIT_AGENT_GRANT_REVOKED = 'agent.grant_revoked';
export const AUDIT_AGENT_TOKEN_ISSUED = 'agent.token_issued';
export const AUDIT_AGENT_TOKEN_REFRESHED = 'agent.token_refreshed';
export const AUDIT_AGENT_TOKEN_REUSE_DETECTED = 'agent.token_reuse_detected';
export const AUDIT_AGENT_TOKEN_REVOKED = 'agent.token_revoked';
export const AUDIT_AGENT_REFUSED = 'agent.refused';
export const AUDIT_AGENT_READ = 'agent.read';
export const AUDIT_AGENT_REQUESTED = 'agent.requested';
export const AUDIT_AGENT_PROPOSED = 'agent.proposed';
export const AUDIT_AGENT_SUGGESTION_ACCEPTED = 'agent.suggestion_accepted';
export const AUDIT_AGENT_SUGGESTION_REJECTED = 'agent.suggestion_rejected';
export const AUDIT_AGENT_SUGGESTION_WITHDRAWN = 'agent.suggestion_withdrawn';
export const AUDIT_AGENT_SUGGESTION_OUTDATED = 'agent.suggestion_outdated';
export const AUDIT_AGENT_ACCEPT_UNDONE = 'agent.accept_undone';
export const AUDIT_AGENT_EDIT_SESSION_OPENED = 'agent.edit_session_opened';
export const AUDIT_AGENT_EDIT_SESSION_CHANGED = 'agent.edit_session_changed';
export const AUDIT_AGENT_EDIT_SESSION_CLOSED = 'agent.edit_session_closed';
export const AUDIT_AGENT_EDITED = 'agent.edited';
export const AUDIT_AGENT_FILE_CREATED = 'agent.file_created';
export const AUDIT_AGENT_FILE_UPLOADED = 'agent.file_uploaded';
export const AUDIT_AGENT_FILE_DELETED = 'agent.file_deleted';
export const AUDIT_AGENT_FILE_MOVED = 'agent.file_moved';
export const AUDIT_AGENT_FILE_REPLACED = 'agent.file_replaced';
export const AUDIT_AGENT_ASSET_STAGED = 'agent.asset_staged';
export const AUDIT_AGENT_COMMITTED = 'agent.committed';
export const AUDIT_AGENT_PUSH_REQUESTED = 'agent.push_requested';
export const AUDIT_AGENT_PENDING_ACTION_REQUESTED = 'agent.pending_action_requested';
export const AUDIT_AGENT_PENDING_ACTION_APPROVED = 'agent.pending_action_approved';
export const AUDIT_AGENT_PENDING_ACTION_REJECTED = 'agent.pending_action_rejected';
export const AUDIT_AGENT_PENDING_ACTION_EXPIRED = 'agent.pending_action_expired';
export const AUDIT_AGENT_PENDING_ACTION_CANCELLED = 'agent.pending_action_cancelled';
export const AUDIT_AGENT_POLICY_CHANGED = 'agent.policy_changed';
export const AUDIT_AGENT_CLIENT_REGISTERED = 'agent.client_registered';
export const AUDIT_AGENT_CLIENT_REQUESTED = 'agent.client_requested';
export const AUDIT_AGENT_CLIENT_REVIEWED = 'agent.client_reviewed';
export const AUDIT_AGENT_CLIENT_PAGE_CHANGED = 'agent.client_page_changed';
export const AUDIT_AGENT_CLIENT_APPROVED = 'agent.client_approved';
export const AUDIT_AGENT_CLIENT_SUSPENDED = 'agent.client_suspended';
export const AUDIT_AGENT_CLIENT_REINSTATED = 'agent.client_reinstated';
export const AUDIT_AGENT_CLIENT_REMOVED = 'agent.client_removed';
export const AUDIT_AGENT_INSTANCE_SETTING_CHANGED = 'agent.instance_setting_changed';
export const AUDIT_AGENT_DISCONNECTED_BY_OWNER = 'agent.disconnected_by_owner';
