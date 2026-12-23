import {
  AGENT_ACTIVITIES,
  AGENT_CAPABILITIES,
  AGENT_CLIENT_CREATION_ROUTES,
  AGENT_CLIENT_GRANT_TYPES,
  AGENT_CLIENT_IDENTITIES,
  AGENT_CLIENT_STATES,
  AGENT_GRANT_PAUSE_REASONS,
  AGENT_GRANT_PROJECT_REMOVED_REASONS,
  AGENT_GRANT_REVOKED_REASONS,
  AGENT_GRANT_STATES,
  AGENT_INSTANCE_DEFAULT_KEYS,
  AGENT_INSTANCE_MODES,
  AGENT_REFUSAL_REASONS,
  AGENT_REQUEST_NOT_DELIVERED_REASONS,
  AGENT_RETURN_KINDS,
  AGENT_SCOPES,
  AGENT_SCOPE_MINIMUM_ROLE,
  AGENT_TOKEN_AUDIENCES,
  AGENT_TOKEN_KINDS,
  NOTIFICATION_KINDS,
  PENDING_ACTION_KINDS,
  PENDING_ACTION_STATES,
  PROJECT_AGENT_DELETE_MOVE_CHOICES,
  PROJECT_AGENT_POLICY_MODES,
  SHIPPED_AGENT_CLIENT_IDS,
  SUGGESTION_OPERATIONS,
  SUGGESTION_OUTCOMES,
  isAgentActivity,
  isAgentCapability,
  isAgentClientCreationRoute,
  isAgentClientGrantType,
  isAgentClientState,
  isAgentGrantPauseReason,
  isAgentGrantProjectRemovedReason,
  isAgentGrantRevokedReason,
  isAgentGrantState,
  isAgentInstanceMode,
  isAgentRefusalReason,
  isAgentRequestNotDeliveredReason,
  isAgentScope,
  isAgentTokenAudience,
  isAgentTokenKind,
  isNotificationKind,
  isPendingActionKind,
  isPendingActionState,
  isProjectAgentDeleteMoveChoice,
  isProjectAgentPolicyMode,
  isSuggestionOperation,
  isSuggestionOutcome,
} from '../../src';

describe('agent closed value sets', () => {
  it('publishes the delegable scopes and nothing that touches members, settings or the account', () => {
    expect([...AGENT_SCOPES]).toEqual([
      'projects:read',
      'files:read',
      'review:read',
      'review:write',
      'files:write',
      'files:create',
      'files:delete',
      'git:read',
      'git:commit',
    ]);
  });

  it('lets a viewer delegate only reading, and requires an editor for every other scope', () => {
    expect(AGENT_SCOPE_MINIMUM_ROLE).toEqual({
      'projects:read': 'viewer',
      'files:read': 'viewer',
      'review:read': 'viewer',
      'review:write': 'editor',
      'files:write': 'editor',
      'files:create': 'editor',
      'files:delete': 'editor',
      'git:read': 'editor',
      'git:commit': 'editor',
    });
  });

  it('names the capabilities the domain grants inside a project', () => {
    expect([...AGENT_CAPABILITIES]).toEqual([
      'read',
      'review.write',
      'edit',
      'create',
      'delete_move',
      'git.read',
      'git.commit',
      'git.push_request',
    ]);
  });

  it('publishes the policy, grant, client, token and approval states as stored', () => {
    expect([...PROJECT_AGENT_POLICY_MODES]).toEqual(['DISABLED', 'SUGGEST_ONLY', 'ALLOWED']);
    expect([...PROJECT_AGENT_DELETE_MOVE_CHOICES]).toEqual(['NEVER', 'WITH_APPROVAL', 'WITHOUT_APPROVAL']);
    expect([...AGENT_INSTANCE_MODES]).toEqual(['off', 'approval_required', 'on']);
    expect([...AGENT_INSTANCE_DEFAULT_KEYS]).toEqual([
      'readMaxBytes',
      'batchMaxChanges',
      'batchMaxBytes',
      'searchMaxResults',
      'editsPerDay',
      'openSuggestionsPerProject',
      'suggestionsPerProposal',
      'maxGrantLifetimeDays',
      'idleRevokeDays',
      'deletionThresholdPercent',
      'deletionThresholdChars',
    ]);
    expect([...AGENT_GRANT_STATES]).toEqual(['ACTIVE', 'PAUSED', 'REVOKED']);
    expect([...AGENT_GRANT_PAUSE_REASONS]).toEqual(['USER', 'QUOTA']);
    expect([...AGENT_GRANT_REVOKED_REASONS]).toEqual([
      'USER',
      'REVOKE_ALL',
      'PASSWORD_CHANGED',
      'PASSWORD_RESET',
      'ACCOUNT_DELETED',
      'REFRESH_REUSE',
      'CODE_REUSE',
      'TOKEN_REVOKED',
      'NO_PROJECTS',
      'IDLE',
      'EXPIRED',
      'CLIENT_REMOVED',
    ]);
    expect([...AGENT_GRANT_PROJECT_REMOVED_REASONS]).toEqual([
      'MEMBER_REMOVED',
      'OWNER_DISCONNECTED',
      'USER_NARROWED',
    ]);
    expect([...AGENT_CLIENT_STATES]).toEqual(['PENDING', 'APPROVED', 'SUSPENDED', 'REMOVED']);
    expect([...AGENT_CLIENT_CREATION_ROUTES]).toEqual([
      'ADMIN',
      'DYNAMIC_REGISTRATION',
      'PRECONFIGURED',
      'METADATA_DOCUMENT',
    ]);
    expect([...AGENT_CLIENT_GRANT_TYPES]).toEqual(['authorization_code', 'refresh_token']);
    expect([...AGENT_TOKEN_KINDS]).toEqual(['ACCESS', 'REFRESH']);
    expect([...AGENT_TOKEN_AUDIENCES]).toEqual(['AGENT_API', 'MCP']);
    expect([...AGENT_CLIENT_IDENTITIES]).toEqual(['verified', 'claimed']);
    expect([...AGENT_RETURN_KINDS]).toEqual(['web', 'this_computer']);
    expect([...PENDING_ACTION_KINDS]).toEqual([
      'DELETE',
      'MOVE',
      'OVERSIZE_EDIT',
      'BINARY_REPLACE',
      'PUSH',
      'DIRECT_WRITE',
    ]);
    expect([...PENDING_ACTION_STATES]).toEqual([
      'PENDING',
      'APPROVED',
      'APPLIED',
      'REJECTED',
      'EXPIRED',
      'CANCELLED',
      'FAILED',
    ]);
  });

  it('publishes the shipped client ids people type into their programs', () => {
    expect(SHIPPED_AGENT_CLIENT_IDS).toEqual({
      cursor: 'asciidocollab-cursor',
      geminiCli: 'asciidocollab-gemini-cli',
      junie: 'asciidocollab-junie',
      copilotCli: 'asciidocollab-copilot-cli',
    });
  });

  it('publishes the suggestion, activity, notification and request vocabularies', () => {
    expect([...SUGGESTION_OPERATIONS]).toEqual([
      'REPLACE',
      'INSERT',
      'DELETE',
      'CREATE_FILE',
      'ADD_BINARY',
      'REPLACE_BINARY',
    ]);
    expect([...SUGGESTION_OUTCOMES]).toEqual(['OPEN', 'ACCEPTING', 'OUTDATED']);
    expect([...AGENT_ACTIVITIES]).toEqual(['READING', 'EDITING', 'PROPOSING', 'WAITING_APPROVAL']);
    expect([...NOTIFICATION_KINDS]).toEqual([
      'AGENT_PAUSED_QUOTA',
      'AGENT_DISCONNECTED_BY_OWNER',
      'AGENT_REVOKED',
      'AGENT_IDLE_REVOKED',
      'PROPOSAL_WAITING',
      'PENDING_ACTION_WAITING',
      'PROJECT_AGENT_POLICY_CHANGED',
      'MENTIONED',
      'AGENT_FALLBACK_NO_GIT',
    ]);
    expect([...AGENT_REQUEST_NOT_DELIVERED_REASONS]).toEqual(['NOT_ALLOWED', 'FROM_AGENT', 'GRANT_INACTIVE', 'TEXT_CHANGED']);
  });

  it('publishes exactly the refusal reasons an agent may be told, never the internal out-of-grant one', () => {
    expect([...AGENT_REFUSAL_REASONS]).toEqual([
      'role',
      'scope',
      'project_policy',
      'project_switch',
      'client_not_allowed',
      'instance_setting',
      'grant_state',
      'claimed',
      'quota',
      'limit',
    ]);
    expect(isAgentRefusalReason('not_in_grant')).toBe(false);
  });

  const guards: ReadonlyArray<[string, readonly string[], (value: unknown) => boolean]> = [
    ['scope', AGENT_SCOPES, isAgentScope],
    ['capability', AGENT_CAPABILITIES, isAgentCapability],
    ['policy mode', PROJECT_AGENT_POLICY_MODES, isProjectAgentPolicyMode],
    ['delete-and-move choice', PROJECT_AGENT_DELETE_MOVE_CHOICES, isProjectAgentDeleteMoveChoice],
    ['instance mode', AGENT_INSTANCE_MODES, isAgentInstanceMode],
    ['grant state', AGENT_GRANT_STATES, isAgentGrantState],
    ['pause reason', AGENT_GRANT_PAUSE_REASONS, isAgentGrantPauseReason],
    ['revoke reason', AGENT_GRANT_REVOKED_REASONS, isAgentGrantRevokedReason],
    ['project removal reason', AGENT_GRANT_PROJECT_REMOVED_REASONS, isAgentGrantProjectRemovedReason],
    ['client state', AGENT_CLIENT_STATES, isAgentClientState],
    ['client creation route', AGENT_CLIENT_CREATION_ROUTES, isAgentClientCreationRoute],
    ['client grant type', AGENT_CLIENT_GRANT_TYPES, isAgentClientGrantType],
    ['token kind', AGENT_TOKEN_KINDS, isAgentTokenKind],
    ['token audience', AGENT_TOKEN_AUDIENCES, isAgentTokenAudience],
    ['pending action kind', PENDING_ACTION_KINDS, isPendingActionKind],
    ['pending action state', PENDING_ACTION_STATES, isPendingActionState],
    ['suggestion operation', SUGGESTION_OPERATIONS, isSuggestionOperation],
    ['suggestion outcome', SUGGESTION_OUTCOMES, isSuggestionOutcome],
    ['agent activity', AGENT_ACTIVITIES, isAgentActivity],
    ['notification kind', NOTIFICATION_KINDS, isNotificationKind],
    ['refusal reason', AGENT_REFUSAL_REASONS, isAgentRefusalReason],
    ['request not-delivered reason', AGENT_REQUEST_NOT_DELIVERED_REASONS, isAgentRequestNotDeliveredReason],
  ];

  it.each(guards)('recognises every %s it publishes', (_name, values, guard) => {
    for (const value of values) {
      expect(guard(value)).toBe(true);
    }
  });

  it.each(guards)('rejects a %s outside its set, in another case, or of another type', (_name, values, guard) => {
    expect(guard('nonsense')).toBe(false);
    expect(guard(values[0].toLowerCase() === values[0] ? values[0].toUpperCase() : values[0].toLowerCase())).toBe(
      false,
    );
    expect(guard(undefined)).toBe(false);
    expect(guard(1)).toBe(false);
  });
});
