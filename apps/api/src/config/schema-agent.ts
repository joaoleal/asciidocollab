import type convict from 'convict';

/** One configurable rate limit: requests allowed per window. */
export interface AgentRateLimit {
  /** Maximum requests per window. */
  rateLimitMax: number;
  /** Window length in milliseconds. */
  rateLimitWindow: number;
}

/** The OAuth endpoints and the MCP server's token exchange, each with its own limit. */
export const AGENT_OAUTH_ENDPOINTS = [
  'discovery',
  'authorize',
  'decision',
  'token',
  'exchange',
  'revoke',
  'register',
] as const;
/** One authorization-server endpoint with a configurable limit. */
export type AgentOAuthEndpoint = (typeof AGENT_OAUTH_ENDPOINTS)[number];

/** The agent route families of `/agent/v1`, each with its own limit keyed by grant. */
export const AGENT_API_FAMILIES = ['read', 'search', 'write', 'upload', 'events'] as const;
/** One agent route family with a configurable limit. */
export type AgentApiFamily = (typeof AGENT_API_FAMILIES)[number];

/** The browser write routes the agent feature adds, its event stream and the review count, each with its own limit. */
export const AGENT_BROWSER_ROUTES = [
  'policyUpdate',
  'projectAgentDisconnect',
  'projectAgentEvents',
  'grantNarrow',
  'grantEditorRequests',
  'grantPause',
  'grantResume',
  'grantRevoke',
  'grantRevokeAll',
  'grantDeclineAll',
  'reviewQueueCount',
  'suggestionCreate',
  'suggestionAccept',
  'suggestionUndoAccept',
  'suggestionReject',
  'pendingActionApprove',
  'pendingActionReject',
  'reauthenticate',
  'connectPage',
  'agentRequestStatus',
  'agentRequest',
  'adminSettings',
  'adminClientRegister',
  'adminClientReview',
  'adminClientApprove',
  'adminClientSuspend',
  'adminClientReinstate',
  'adminClientRemove',
] as const;
/** One browser agent route with a configurable limit. */
export type AgentBrowserRoute = (typeof AGENT_BROWSER_ROUTES)[number];

/** Limits that seed the instance defaults an administrator may override. */
export interface AgentDefaultsConfig {
  /** Largest text a single read returns, in bytes. */
  readMaxBytes: number;
  /** Most changes one edit batch may carry. */
  batchMaxChanges: number;
  /** Largest edit batch body, in bytes. */
  batchMaxBytes: number;
  /** Most results one search returns. */
  searchMaxResults: number;
  /** Applied writes a grant may make per UTC day. */
  editsPerDay: number;
  /** Open suggestions a grant may hold in one project. */
  openSuggestionsPerProject: number;
  /** Suggestions one proposal may carry. */
  suggestionsPerProposal: number;
  /** Longest lifetime a grant may be given, in days. */
  maxGrantLifetimeDays: number;
  /** Days without use after which a grant is revoked. */
  idleRevokeDays: number;
  /** Share of a file an edit may delete before it needs approval, in percent. */
  deletionThresholdPercent: number;
  /** Characters an edit may delete before it needs approval. */
  deletionThresholdChars: number;
}

/** Lifetimes of the credentials the authorization server issues. */
export interface AgentTokenLifetimesConfig {
  /** Access token lifetime in milliseconds. */
  accessTokenTtlMs: number;
  /** Authorization code lifetime in milliseconds. */
  authorizationCodeTtlMs: number;
  /** Lifetime of an agent-interface token exchanged for an MCP token, in milliseconds. */
  exchangedTokenTtlMs: number;
}

/** Limits on the tree of an uploaded SVG, checked before it is kept. */
export interface AgentSvgConfig {
  /** Deepest element nesting, the root counting as one. */
  maxDepth: number;
  /** Most elements in one file. */
  maxElements: number;
}

/** Limits on agent event streams. */
export interface AgentStreamsConfig {
  /** Streams one grant may hold open at once. */
  perGrantCap: number;
  /** Longest a stream stays open before the agent must reconnect, in milliseconds. */
  maxAgeMs: number;
  /** How often an open stream re-runs its authorization, in milliseconds. */
  recheckPeriodMs: number;
}

/** Limits on the browser stream of the agents in a person's projects. */
export interface AgentBrowserStreamsConfig {
  /** Streams one person may hold open at once, across browsers and devices. */
  perUserCap: number;
  /** Longest a stream stays open before the browser connects again, in milliseconds. */
  maxAgeMs: number;
}

/** Configuration of the agent interface, its authorization server and the agent browser routes. */
export interface AgentConfig {
  /** Per-endpoint limits of the OAuth authorization server. */
  oauth: Record<AgentOAuthEndpoint, AgentRateLimit>;
  /** Per-family limits of `/agent/v1`, keyed by grant. */
  api: Record<AgentApiFamily, AgentRateLimit>;
  /** Per-family limits of `/agent/v1` shared by every grant of one client, so a widely installed agent cannot flood the instance. */
  apiPerClient: Record<AgentApiFamily, AgentRateLimit>;
  /** Per-route limits of the browser routes the agent feature adds. */
  browser: Record<AgentBrowserRoute, AgentRateLimit>;
  /** Per-address limit on agent and token requests that fail authentication, applied before any token lookup. */
  failedAuthentication: AgentRateLimit;
  /**
   * Addresses and CIDR ranges of the MCP servers. A request from one is counted, for failed authentication and the
   * token exchange's limit, under the assistant address it forwards; nobody else's forwarded address is believed.
   */
  mcpServerAddresses: string[];
  /** Credential lifetimes. */
  tokens: AgentTokenLifetimesConfig;
  /** Seeds of the instance defaults. */
  defaults: AgentDefaultsConfig;
  /** Event stream limits. */
  streams: AgentStreamsConfig;
  /** Limits on uploaded SVG files, people's and agents' alike. */
  svg: AgentSvgConfig;
  /** Limits on the project list's stream of agent changes. */
  browserStreams: AgentBrowserStreamsConfig;
  /** How long the API waits for a collab call before giving up, in milliseconds; also each write's deadline. */
  collabCallDeadlineMs: number;
  /**
   * Proves that a caller is the MCP server; the internal agent routes answer nobody while it is empty. Consent
   * request ids are signed under a key derived from it. Required in production, identical on every API and MCP process.
   */
  internalSecret: string;
}

/** Shortest service secret accepted, in characters. */
export const AGENT_INTERNAL_SECRET_MIN_LENGTH = 32;

/**
 * Turns a camelCase config key into the upper snake case used in environment variable names.
 *
 * @param key - The camelCase key, such as `policyUpdate`.
 * @returns The key in upper snake case, such as `POLICY_UPDATE`.
 */
function toEnvironmentSegment(key: string): string {
  return key.replaceAll(/([a-z0-9])([A-Z])/g, '$1_$2').toUpperCase();
}

/**
 * Builds the convict schema of one rate limit pair bound to `ASCIIDOCOLLAB_AGENT_<GROUP>_<KEY>_RATE_LIMIT_*`.
 *
 * @param group - The environment group, such as `OAUTH`, `API` or `BROWSER`.
 * @param key - The endpoint, family or route key.
 * @param defaults - The default limit.
 * @returns The schema fragment for that pair.
 */
function rateLimitSchema(group: string, key: string, defaults: AgentRateLimit): convict.Schema<AgentRateLimit> {
  const prefix = `ASCIIDOCOLLAB_AGENT_${group}_${toEnvironmentSegment(key)}`;
  return {
    rateLimitMax: {
      doc: `Maximum ${key} requests per window.`,
      format: 'positive-int',
      default: defaults.rateLimitMax,
      env: `${prefix}_RATE_LIMIT_MAX`,
    },
    rateLimitWindow: {
      doc: `${key} rate limit window in milliseconds.`,
      format: 'positive-int',
      default: defaults.rateLimitWindow,
      env: `${prefix}_RATE_LIMIT_WINDOW`,
    },
  };
}

const MINUTE_MS = 60_000;
const HOUR_MS = 3_600_000;

const OAUTH_DEFAULTS: Record<AgentOAuthEndpoint, AgentRateLimit> = {
  discovery: { rateLimitMax: 120, rateLimitWindow: MINUTE_MS },
  authorize: { rateLimitMax: 30, rateLimitWindow: MINUTE_MS },
  decision: { rateLimitMax: 30, rateLimitWindow: MINUTE_MS },
  token: { rateLimitMax: 60, rateLimitWindow: MINUTE_MS },
  // Every assistant of an office may share one address and exchange at once after a restart; failures have their own lockout.
  exchange: { rateLimitMax: 600, rateLimitWindow: MINUTE_MS },
  revoke: { rateLimitMax: 30, rateLimitWindow: MINUTE_MS },
  register: { rateLimitMax: 5, rateLimitWindow: HOUR_MS },
};

const API_DEFAULTS: Record<AgentApiFamily, AgentRateLimit> = {
  read: { rateLimitMax: 600, rateLimitWindow: MINUTE_MS },
  search: { rateLimitMax: 60, rateLimitWindow: MINUTE_MS },
  write: { rateLimitMax: 120, rateLimitWindow: MINUTE_MS },
  upload: { rateLimitMax: 30, rateLimitWindow: MINUTE_MS },
  events: { rateLimitMax: 30, rateLimitWindow: MINUTE_MS },
};

/** Every grant of one client together: ten times what a single grant may do. */
const API_PER_CLIENT_DEFAULTS: Record<AgentApiFamily, AgentRateLimit> = {
  read: { rateLimitMax: 6000, rateLimitWindow: MINUTE_MS },
  search: { rateLimitMax: 600, rateLimitWindow: MINUTE_MS },
  write: { rateLimitMax: 1200, rateLimitWindow: MINUTE_MS },
  upload: { rateLimitMax: 300, rateLimitWindow: MINUTE_MS },
  events: { rateLimitMax: 300, rateLimitWindow: MINUTE_MS },
};

const BROWSER_DEFAULT: AgentRateLimit = { rateLimitMax: 60, rateLimitWindow: MINUTE_MS };
const BROWSER_OVERRIDES = {
  // Every load of the project list opens the stream, and a refused one leaves the cards stale.
  projectAgentEvents: { rateLimitMax: 300, rateLimitWindow: MINUTE_MS },
  // Every open page counts again on each event of its project.
  reviewQueueCount: { rateLimitMax: 300, rateLimitWindow: MINUTE_MS },
  grantRevokeAll: { rateLimitMax: 10, rateLimitWindow: MINUTE_MS },
  // Its body is by far the largest a browser sends.
  suggestionUndoAccept: { rateLimitMax: 20, rateLimitWindow: MINUTE_MS },
  reauthenticate: { rateLimitMax: 10, rateLimitWindow: 15 * MINUTE_MS },
  // Each may put a line in front of an administrator.
  agentRequest: { rateLimitMax: 10, rateLimitWindow: MINUTE_MS },
  adminClientRegister: { rateLimitMax: 20, rateLimitWindow: HOUR_MS },
  // Each review reads a page on the internet.
  adminClientReview: { rateLimitMax: 10, rateLimitWindow: MINUTE_MS },
} satisfies Partial<Record<AgentBrowserRoute, AgentRateLimit>>;

/**
 * Builds the schema of one positive integer setting bound to `ASCIIDOCOLLAB_AGENT_<NAME>`.
 *
 * @param name - The environment name after the `ASCIIDOCOLLAB_AGENT_` prefix.
 * @param description - What the setting controls, shown in convict's documentation.
 * @param defaultValue - Used when neither a config file nor the environment sets it.
 * @returns The schema entry.
 */
function positiveInt(name: string, description: string, defaultValue: number): convict.SchemaObj<number> {
  return { doc: description, format: 'positive-int', default: defaultValue, env: `ASCIIDOCOLLAB_AGENT_${name}` };
}

/** Convict schema fragment for the agent interface, its authorization server and the agent browser routes. */
export const agentSchema: convict.Schema<AgentConfig> = {
  oauth: {
    discovery: rateLimitSchema('OAUTH', 'discovery', OAUTH_DEFAULTS.discovery),
    authorize: rateLimitSchema('OAUTH', 'authorize', OAUTH_DEFAULTS.authorize),
    decision: rateLimitSchema('OAUTH', 'decision', OAUTH_DEFAULTS.decision),
    token: rateLimitSchema('OAUTH', 'token', OAUTH_DEFAULTS.token),
    exchange: rateLimitSchema('OAUTH', 'exchange', OAUTH_DEFAULTS.exchange),
    revoke: rateLimitSchema('OAUTH', 'revoke', OAUTH_DEFAULTS.revoke),
    register: rateLimitSchema('OAUTH', 'register', OAUTH_DEFAULTS.register),
  },
  api: {
    read: rateLimitSchema('API', 'read', API_DEFAULTS.read),
    search: rateLimitSchema('API', 'search', API_DEFAULTS.search),
    write: rateLimitSchema('API', 'write', API_DEFAULTS.write),
    upload: rateLimitSchema('API', 'upload', API_DEFAULTS.upload),
    events: rateLimitSchema('API', 'events', API_DEFAULTS.events),
  },
  apiPerClient: {
    read: rateLimitSchema('API_CLIENT', 'read', API_PER_CLIENT_DEFAULTS.read),
    search: rateLimitSchema('API_CLIENT', 'search', API_PER_CLIENT_DEFAULTS.search),
    write: rateLimitSchema('API_CLIENT', 'write', API_PER_CLIENT_DEFAULTS.write),
    upload: rateLimitSchema('API_CLIENT', 'upload', API_PER_CLIENT_DEFAULTS.upload),
    events: rateLimitSchema('API_CLIENT', 'events', API_PER_CLIENT_DEFAULTS.events),
  },
  browser: {
    policyUpdate: rateLimitSchema('BROWSER', 'policyUpdate', BROWSER_DEFAULT),
    projectAgentDisconnect: rateLimitSchema('BROWSER', 'projectAgentDisconnect', BROWSER_DEFAULT),
    projectAgentEvents: rateLimitSchema('BROWSER', 'projectAgentEvents', BROWSER_OVERRIDES.projectAgentEvents),
    grantNarrow: rateLimitSchema('BROWSER', 'grantNarrow', BROWSER_DEFAULT),
    grantEditorRequests: rateLimitSchema('BROWSER', 'grantEditorRequests', BROWSER_DEFAULT),
    grantPause: rateLimitSchema('BROWSER', 'grantPause', BROWSER_DEFAULT),
    grantResume: rateLimitSchema('BROWSER', 'grantResume', BROWSER_DEFAULT),
    grantRevoke: rateLimitSchema('BROWSER', 'grantRevoke', BROWSER_DEFAULT),
    grantRevokeAll: rateLimitSchema('BROWSER', 'grantRevokeAll', BROWSER_OVERRIDES.grantRevokeAll),
    grantDeclineAll: rateLimitSchema('BROWSER', 'grantDeclineAll', BROWSER_DEFAULT),
    reviewQueueCount: rateLimitSchema('BROWSER', 'reviewQueueCount', BROWSER_OVERRIDES.reviewQueueCount),
    suggestionCreate: rateLimitSchema('BROWSER', 'suggestionCreate', BROWSER_DEFAULT),
    suggestionAccept: rateLimitSchema('BROWSER', 'suggestionAccept', BROWSER_DEFAULT),
    suggestionUndoAccept: rateLimitSchema('BROWSER', 'suggestionUndoAccept', BROWSER_OVERRIDES.suggestionUndoAccept),
    suggestionReject: rateLimitSchema('BROWSER', 'suggestionReject', BROWSER_DEFAULT),
    pendingActionApprove: rateLimitSchema('BROWSER', 'pendingActionApprove', BROWSER_DEFAULT),
    pendingActionReject: rateLimitSchema('BROWSER', 'pendingActionReject', BROWSER_DEFAULT),
    reauthenticate: rateLimitSchema('BROWSER', 'reauthenticate', BROWSER_OVERRIDES.reauthenticate),
    connectPage: rateLimitSchema('BROWSER', 'connectPage', BROWSER_DEFAULT),
    agentRequestStatus: rateLimitSchema('BROWSER', 'agentRequestStatus', BROWSER_DEFAULT),
    agentRequest: rateLimitSchema('BROWSER', 'agentRequest', BROWSER_OVERRIDES.agentRequest),
    adminSettings: rateLimitSchema('BROWSER', 'adminSettings', BROWSER_DEFAULT),
    adminClientRegister: rateLimitSchema('BROWSER', 'adminClientRegister', BROWSER_OVERRIDES.adminClientRegister),
    adminClientReview: rateLimitSchema('BROWSER', 'adminClientReview', BROWSER_OVERRIDES.adminClientReview),
    adminClientApprove: rateLimitSchema('BROWSER', 'adminClientApprove', BROWSER_DEFAULT),
    adminClientSuspend: rateLimitSchema('BROWSER', 'adminClientSuspend', BROWSER_DEFAULT),
    adminClientReinstate: rateLimitSchema('BROWSER', 'adminClientReinstate', BROWSER_DEFAULT),
    adminClientRemove: rateLimitSchema('BROWSER', 'adminClientRemove', BROWSER_DEFAULT),
  },
  failedAuthentication: rateLimitSchema('FAILED', 'authentication', { rateLimitMax: 30, rateLimitWindow: MINUTE_MS }),
  mcpServerAddresses: {
    doc:
      'Addresses and CIDR ranges of the MCP servers, separated by commas. A token exchange or agent request from one is counted, ' +
      'for failed authentication and the exchange limit, under the assistant address it forwards. Empty: none.',
    format: 'address-list',
    default: [],
    env: 'ASCIIDOCOLLAB_AGENT_MCP_SERVER_ADDRESSES',
  },
  tokens: {
    accessTokenTtlMs: positiveInt('ACCESS_TOKEN_TTL_MS', 'Access token lifetime in milliseconds.', 10 * MINUTE_MS),
    authorizationCodeTtlMs: positiveInt(
      'AUTHORIZATION_CODE_TTL_MS',
      'Authorization code lifetime in milliseconds.',
      MINUTE_MS,
    ),
    exchangedTokenTtlMs: positiveInt(
      'EXCHANGED_TOKEN_TTL_MS',
      'Lifetime of an agent-interface token exchanged for an MCP token, in milliseconds.',
      5 * MINUTE_MS,
    ),
  },
  defaults: {
    readMaxBytes: positiveInt('DEFAULT_READ_MAX_BYTES', 'Largest text a single agent read returns, in bytes.', 1_048_576),
    batchMaxChanges: positiveInt('DEFAULT_BATCH_MAX_CHANGES', 'Most changes one agent edit batch may carry.', 100),
    batchMaxBytes: positiveInt('DEFAULT_BATCH_MAX_BYTES', 'Largest agent edit batch body, in bytes.', 262_144),
    searchMaxResults: positiveInt('DEFAULT_SEARCH_MAX_RESULTS', 'Most results one agent search returns.', 200),
    editsPerDay: positiveInt('DEFAULT_EDITS_PER_DAY', 'Applied writes a grant may make per UTC day.', 2000),
    openSuggestionsPerProject: positiveInt(
      'DEFAULT_OPEN_SUGGESTIONS_PER_PROJECT',
      'Open suggestions a grant may hold in one project.',
      500,
    ),
    suggestionsPerProposal: positiveInt(
      'DEFAULT_SUGGESTIONS_PER_PROPOSAL',
      'Suggestions one agent proposal may carry.',
      200,
    ),
    maxGrantLifetimeDays: positiveInt('DEFAULT_MAX_GRANT_LIFETIME_DAYS', 'Longest lifetime a grant may be given, in days.', 90),
    idleRevokeDays: positiveInt('DEFAULT_IDLE_REVOKE_DAYS', 'Days without use after which a grant is revoked.', 30),
    deletionThresholdPercent: {
      doc: 'Share of a file an agent edit may delete before it needs approval, in percent.',
      format: 'percent-int',
      default: 20,
      env: 'ASCIIDOCOLLAB_AGENT_DEFAULT_DELETION_THRESHOLD_PERCENT',
    },
    deletionThresholdChars: positiveInt(
      'DEFAULT_DELETION_THRESHOLD_CHARS',
      'Characters an agent edit may delete before it needs approval.',
      2000,
    ),
  },
  streams: {
    perGrantCap: positiveInt('STREAM_PER_GRANT_CAP', 'Event streams one grant may hold open at once.', 4),
    maxAgeMs: positiveInt('STREAM_MAX_AGE_MS', 'Longest an agent event stream stays open, in milliseconds.', 2 * HOUR_MS),
    recheckPeriodMs: positiveInt(
      'STREAM_RECHECK_PERIOD_MS',
      'How often an open agent event stream re-runs its authorization, in milliseconds.',
      30_000,
    ),
  },
  svg: {
    maxDepth: positiveInt('SVG_MAX_DEPTH', 'Deepest element nesting an uploaded SVG may have; deeper files are refused.', 64),
    maxElements: positiveInt('SVG_MAX_ELEMENTS', 'Most elements an uploaded SVG may have; larger files are refused.', 50_000),
  },
  browserStreams: {
    perUserCap: positiveInt(
      'BROWSER_STREAM_PER_USER_CAP',
      'Streams of agent changes for the project list one person may hold open at once; a browser holds one for all its tabs.',
      10,
    ),
    maxAgeMs: positiveInt(
      'BROWSER_STREAM_MAX_AGE_MS',
      "Longest a project list's stream of agent changes stays open before the browser connects again, in milliseconds.",
      2 * HOUR_MS,
    ),
  },
  collabCallDeadlineMs: positiveInt(
    'COLLAB_CALL_DEADLINE_MS',
    'How long the API waits for a collab call made for an agent, in milliseconds; also the deadline every write carries.',
    5000,
  ),
  internalSecret: {
    doc: `Proves to the API that a caller is the MCP server: at least ${AGENT_INTERNAL_SECRET_MIN_LENGTH} printable characters without spaces (e.g. openssl rand -base64 32). Required in production, and identical on every API and MCP server process.`,
    format: 'agent-internal-secret',
    default: '',
    sensitive: true,
    env: 'ASCIIDOCOLLAB_AGENT_INTERNAL_SECRET',
  },
};

/**
 * Enforces what the per-field formats cannot: in production the service secret must be set, because
 * without it the MCP server cannot be told from anyone else and no assistant could connect.
 *
 * @param environment - The resolved application environment (`production`, `development` or `test`).
 * @param agent - The resolved `agent` config fragment.
 * @throws {Error} If the environment is production and the service secret is empty.
 */
export function assertAgentConfigConsistent(environment: string, agent: AgentConfig): void {
  if (environment === 'production' && agent.internalSecret === '') {
    throw new Error('ASCIIDOCOLLAB_AGENT_INTERNAL_SECRET is required in production');
  }
}
