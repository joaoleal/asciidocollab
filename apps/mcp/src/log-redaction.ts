/**
 * OAuth parameters blanked in a logged request's body and query, should a request carrying one be logged.
 */
const AGENT_CREDENTIAL_FIELDS = ['refresh_token', 'access_token', 'code', 'code_verifier', 'client_secret', 'token'] as const;

/** Names under which this server's own code carries a token or the service secret. */
const HELD_CREDENTIAL_FIELDS = ['token', 'accessToken', 'mcpToken', 'internalSecret', 'agentInternalSecret'] as const;

/** Headers that carry a credential, in the spellings Node and fetch use. */
const CREDENTIAL_HEADERS = ['cookie', 'Cookie', 'authorization', 'Authorization', 'x-agent-internal-secret', 'X-Agent-Internal-Secret'] as const;

/** Every redaction path handed to pino, in pino's path syntax. */
export const MCP_LOG_REDACT_PATHS: readonly string[] = [
  ...CREDENTIAL_HEADERS.map((header) => `req.headers["${header}"]`),
  ...CREDENTIAL_HEADERS.map((header) => `*.headers["${header}"]`),
  ...AGENT_CREDENTIAL_FIELDS.map((field) => `req.body.${field}`),
  ...AGENT_CREDENTIAL_FIELDS.map((field) => `req.query.${field}`),
  ...HELD_CREDENTIAL_FIELDS,
  ...HELD_CREDENTIAL_FIELDS.map((field) => `*.${field}`),
];
