import type { FastifyRequest } from 'fastify';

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

/**
 * Parameters that carry a secret or a personal detail, by name, in a body or a query string. The device
 * page's typed user code and the consent page's request id stand in for a device code and an
 * authorization request.
 */
const SENSITIVE_PARAMETERS: ReadonlySet<string> = new Set([
  'password',
  'currentPassword',
  'newPassword',
  'token',
  'email',
  'accountUsername',
  'userCode',
  'requestId',
  ...AGENT_CREDENTIAL_FIELDS,
]);

/** What a blanked value reads as, the same text pino's redaction writes. */
const REDACTED = '[Redacted]';

/** Every redaction path handed to pino, in pino's path syntax; the query string is blanked by {@link redactUrl}. */
export const API_LOG_REDACT_PATHS: readonly string[] = [
  'req.headers.cookie',
  'req.headers.authorization',
  'req.headers.dpop',
  ...[...SENSITIVE_PARAMETERS].map((field) => `req.body.${field}`),
];

/** Reads a query parameter's name, or null when it is not valid percent-encoding. */
function parameterName(part: string): string | null {
  const raw = part.split('=', 1)[0].replaceAll('+', ' ');
  try {
    return decodeURIComponent(raw);
  } catch {
    return null;
  }
}

/**
 * Blanks the value of every sensitive parameter in a request address's query string, leaving the path
 * and every other parameter as they came. A parameter whose name cannot be decoded is blanked too.
 *
 * @param url - The request's address, path and query.
 * @returns The address with those values replaced by `[Redacted]`.
 */
export function redactUrl(url: string): string {
  const mark = url.indexOf('?');
  if (mark === -1) return url;
  const parts = url
    .slice(mark + 1)
    .split('&')
    .map((part) => {
      const name = parameterName(part);
      if (name !== null && !SENSITIVE_PARAMETERS.has(name)) return part;
      return `${part.split('=', 1)[0]}=${encodeURIComponent(REDACTED)}`;
    });
  return `${url.slice(0, mark)}?${parts.join('&')}`;
}

/**
 * Pino serializers for the API's Fastify logger. Fastify's own request serializer writes the address with
 * its query string, which a redaction path cannot reach into, so this one writes the same fields with
 * the sensitive query parameters blanked.
 */
export const API_LOG_SERIALIZERS = {
  /**
   * Writes a request as Fastify does, with its address redacted.
   *
   * @param request - The request being logged.
   * @returns The fields logged for it.
   */
  req(request: FastifyRequest) {
    const version = request.headers['accept-version'];
    return {
      method: request.method,
      url: redactUrl(request.url),
      version: typeof version === 'string' ? version : undefined,
      host: request.host,
      remoteAddress: request.ip,
      remotePort: request.socket?.remotePort,
    };
  },
};
