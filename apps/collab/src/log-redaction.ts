import { AGENT_INTERNAL_SECRET_HEADER } from '@asciidocollab/shared';

/**
 * Request fields every collab logger blanks before anything is written: the session cookie in both
 * header spellings, and every agent credential, should a request carrying one ever be logged here.
 */
const AGENT_CREDENTIAL_FIELDS = [
  'refresh_token',
  'access_token',
  'code',
  'code_verifier',
  'client_secret',
] as const;

/** Every redaction path handed to pino, in pino's path syntax. */
export const COLLAB_LOG_REDACT_PATHS: readonly string[] = [
  'req.headers.cookie',
  'req.headers.Cookie',
  'req.headers.authorization',
  'req.headers.Authorization',
  `req.headers["${AGENT_INTERNAL_SECRET_HEADER}"]`,
  ...AGENT_CREDENTIAL_FIELDS.map((field) => `req.body.${field}`),
  ...AGENT_CREDENTIAL_FIELDS.map((field) => `req.query.${field}`),
];
