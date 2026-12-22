/**
 * Fields the MCP server's logger blanks before anything is written: the session cookie and every
 * credential an agent sends with an MCP request (its token and DPoP proof, in either header spelling,
 * and the OAuth parameters should a request carrying one be logged), and the tokens this server holds
 * for an agent: the MCP token, the agent-interface token it was exchanged for, and the proofs it signs.
 */
const AGENT_CREDENTIAL_FIELDS = [
  'refresh_token',
  'access_token',
  'code',
  'code_verifier',
  'device_code',
  'user_code',
  'subject_token',
  'subject_dpop',
  'client_secret',
] as const;

/** Names under which this server's own code carries a token or a proof. */
const HELD_CREDENTIAL_FIELDS = ['exchangedToken', 'accessToken', 'mcpToken', 'subjectToken', 'proof'] as const;

/** Headers that carry a credential, in the spellings Node and fetch use. */
const CREDENTIAL_HEADERS = ['cookie', 'Cookie', 'authorization', 'Authorization', 'dpop', 'DPoP'] as const;

/** Every redaction path handed to pino, in pino's path syntax. */
export const MCP_LOG_REDACT_PATHS: readonly string[] = [
  ...CREDENTIAL_HEADERS.map((header) => `req.headers.${header}`),
  ...CREDENTIAL_HEADERS.map((header) => `*.headers.${header}`),
  ...AGENT_CREDENTIAL_FIELDS.map((field) => `req.body.${field}`),
  ...AGENT_CREDENTIAL_FIELDS.map((field) => `req.query.${field}`),
  ...HELD_CREDENTIAL_FIELDS,
  ...HELD_CREDENTIAL_FIELDS.map((field) => `*.${field}`),
];
