/**
 * Request fields the API's logger blanks before anything is written.
 *
 * Covers the session cookie and passwords of browser requests and every credential an agent or the
 * authorization server can carry: the `Authorization` and `DPoP` headers, and the token, code,
 * verifier and secret parameters of the OAuth endpoints, whether they arrive in a form body or a query.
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

/** Every redaction path handed to pino, in pino's path syntax. */
export const API_LOG_REDACT_PATHS: readonly string[] = [
  'req.headers.cookie',
  'req.headers.authorization',
  'req.headers.dpop',
  'req.body.password',
  'req.body.currentPassword',
  'req.body.newPassword',
  'req.body.token',
  'req.body.email',
  'req.body.accountUsername',
  // The device page's typed user code and the consent page's request id stand in for a device code
  // and an authorization request.
  'req.body.userCode',
  'req.body.requestId',
  ...AGENT_CREDENTIAL_FIELDS.map((field) => `req.body.${field}`),
  ...AGENT_CREDENTIAL_FIELDS.map((field) => `req.query.${field}`),
];
