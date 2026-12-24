/** @file The MCP server's configuration, from `ASCIIDOCOLLAB_MCP_*` and the variables it shares with the API. */
import { isIP } from 'node:net';
import convict from 'convict';
import type { McpServerSettings } from './server.js';

/** Everything the entry point needs. */
export interface McpConfig {
  /** The address to bind. */
  readonly host: string;
  /** The port to listen on. */
  readonly port: number;
  /** Where the agent interface and token exchange are reached, on the network this server shares with the API. */
  readonly agentApiUrl: string;
  /** The service secret that proves this server to the API; the same value is set there. */
  readonly agentInternalSecret: string;
  /** How long one agent-interface call may take, in ms. */
  readonly requestTimeoutMs: number;
  /** The HTTP server's settings. */
  readonly server: McpServerSettings;
}

/** Shortest service secret taken, in characters; the API asks the same. */
const MIN_SECRET_LENGTH = 32;

/** Longest a listening stream may stay open, in ms: two hours. */
const MAX_STREAM_AGE_MS = 7_200_000;

/**
 * Checks a positive integer.
 *
 * @param value - The value read.
 * @throws {Error} When it is not a positive integer.
 */
function positive(value: unknown): void {
  if (typeof value !== 'number' || !Number.isInteger(value) || value <= 0) throw new Error('must be a positive integer');
}

/**
 * Checks an origin: an http(s) URL with nothing after its host but an optional `/`.
 *
 * @param value - The value read.
 * @throws {Error} When it is no origin.
 */
function origin(value: unknown): void {
  if (typeof value !== 'string') throw new TypeError('must be an http(s) origin');
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new TypeError('must be an http(s) origin');
  }
  if ((url.protocol !== 'https:' && url.protocol !== 'http:') || url.pathname !== '/' || url.search !== '' || url.hash !== '') {
    throw new TypeError('must be an http(s) origin, without a path');
  }
}

/**
 * Checks the service secret: long enough not to be guessed, and of characters a header can carry.
 *
 * @param value - The value read.
 * @throws {Error} When it is missing, short or no header value; the text never repeats it.
 */
function serviceSecret(value: unknown): void {
  if (typeof value !== 'string' || value.length < MIN_SECRET_LENGTH || !/^[\u0021-\u007E]+$/.test(value)) {
    throw new TypeError(
      `ASCIIDOCOLLAB_AGENT_INTERNAL_SECRET must be set to the API's value: at least ${MIN_SECRET_LENGTH} printable ASCII characters without spaces`,
    );
  }
}

/**
 * Splits a comma-separated list of the edge proxy's addresses; `false` or nothing is none.
 *
 * @param value - The value read.
 * @returns The entries, or the value as it came when it is no string.
 */
function proxyList(value: unknown): unknown {
  if (typeof value !== 'string') return value;
  const trimmed = value.trim();
  if (trimmed === 'false' || trimmed === '') return [];
  return trimmed.split(',').map((entry) => entry.trim()).filter((entry) => entry !== '');
}

/**
 * Checks a list of addresses and CIDR ranges. `true` is refused: believing every caller's
 * `X-Forwarded-For` lets any neighbour pick the address it is counted under. A name is refused too, since
 * it could come to mean another container.
 *
 * @param value - The value read.
 * @throws {Error} When an entry is no address or range.
 */
function proxyAddresses(value: unknown): void {
  const error = 'must be false or the edge proxy\'s addresses and CIDR ranges, comma-separated (never true)';
  if (!Array.isArray(value)) throw new TypeError(error);
  for (const entry of value) {
    if (typeof entry !== 'string') throw new TypeError(error);
    const [address = '', prefix, ...rest] = entry.split('/');
    const family = isIP(address);
    const prefixOk = prefix === undefined || (/^\d{1,3}$/.test(prefix) && Number(prefix) <= (family === 4 ? 32 : 128));
    if (family === 0 || rest.length > 0 || !prefixOk) throw new TypeError(`${error}, got "${entry}"`);
  }
}

convict.addFormat({ name: 'mcp-trusted-proxies', coerce: proxyList, validate: proxyAddresses });

/**
 * Removes the trailing slashes of an address.
 *
 * @param url - The address as configured.
 * @returns It without trailing `/`.
 */
function trimmed(url: string): string {
  let result = url;
  while (result.endsWith('/')) result = result.slice(0, -1);
  return result;
}

/**
 * Reads the configuration.
 *
 * @param environment - The environment variables to read.
 * @returns The validated configuration.
 * @throws {Error} When a variable is missing or out of bounds.
 */
export function loadMcpConfig(environment: Readonly<Record<string, string | undefined>> = process.env): McpConfig {
  const config = convict({
    host: { doc: 'Address to bind.', format: String, default: '127.0.0.1', env: 'ASCIIDOCOLLAB_MCP_HOST' },
    port: { doc: 'Port to listen on.', format: 'port', default: 4005, env: 'ASCIIDOCOLLAB_MCP_PORT' },
    publicUrl: {
      doc: 'The public origin users reach, as the API names it: `/mcp` under it is this server.',
      format: origin,
      default: '',
      env: 'ASCIIDOCOLLAB_MCP_PUBLIC_URL',
    },
    agentApiUrl: { doc: 'Where the API is reached.', format: origin, default: 'http://localhost:4000', env: 'ASCIIDOCOLLAB_MCP_AGENT_API_URL' },
    agentInternalSecret: {
      doc: 'Service secret sent with every call to the API; the same value as there.',
      format: serviceSecret,
      default: '',
      sensitive: true,
      env: 'ASCIIDOCOLLAB_AGENT_INTERNAL_SECRET',
    },
    allowedOrigins: {
      doc: 'Origins whose pages may call the server, comma-separated; the public origin when empty.',
      format: String,
      default: '',
      env: 'ASCIIDOCOLLAB_MCP_ALLOWED_ORIGINS',
    },
    maxSessions: { doc: 'Sessions open at once.', format: positive, default: 1000, env: 'ASCIIDOCOLLAB_MCP_MAX_SESSIONS' },
    maxSessionsPerGrant: { doc: 'Sessions one grant may hold.', format: positive, default: 10, env: 'ASCIIDOCOLLAB_MCP_MAX_SESSIONS_PER_GRANT' },
    maxSessionsPerPerson: { doc: 'Sessions one person may hold, over all their grants.', format: positive, default: 50, env: 'ASCIIDOCOLLAB_MCP_MAX_SESSIONS_PER_PERSON' },
    maxConcurrentRequestsPerSession: {
      doc: 'Requests in progress per session.',
      format: positive,
      default: 8,
      env: 'ASCIIDOCOLLAB_MCP_MAX_CONCURRENT_REQUESTS_PER_SESSION',
    },
    maxConcurrentRequestsPerPerson: {
      doc: 'Requests in progress for one person, over all their sessions; each may hold a whole answer in memory.',
      format: positive,
      default: 32,
      env: 'ASCIIDOCOLLAB_MCP_MAX_CONCURRENT_REQUESTS_PER_PERSON',
    },
    maxSubscriptionsPerSession: {
      doc: 'Resources one session may follow.',
      format: positive,
      default: 20,
      env: 'ASCIIDOCOLLAB_MCP_MAX_SUBSCRIPTIONS_PER_SESSION',
    },
    sessionIdleMs: { doc: 'Idle time that ends a session, in ms.', format: positive, default: 1_800_000, env: 'ASCIIDOCOLLAB_MCP_SESSION_IDLE_MS' },
    streamMaxAgeMs: {
      doc: 'Age at which a listening stream is closed, in ms; two hours at most.',
      format: (value: unknown) => {
        positive(value);
        if (typeof value === 'number' && value > MAX_STREAM_AGE_MS) throw new Error('must be at most two hours');
      },
      default: MAX_STREAM_AGE_MS,
      env: 'ASCIIDOCOLLAB_MCP_STREAM_MAX_AGE_MS',
    },
    failedAuthMax: { doc: 'Failed authentications per address and window.', format: positive, default: 30, env: 'ASCIIDOCOLLAB_MCP_FAILED_AUTH_MAX' },
    failedAuthWindowMs: { doc: 'The window, in ms.', format: positive, default: 60_000, env: 'ASCIIDOCOLLAB_MCP_FAILED_AUTH_WINDOW_MS' },
    maxUploadBytes: {
      doc: 'The instance upload limit, shared with the API.',
      format: positive,
      default: 20_971_520,
      env: 'ASCIIDOCOLLAB_STORAGE_MAX_UPLOAD_BYTES',
    },
    trustedProxies: {
      doc: 'The edge proxy\'s addresses and CIDR ranges, whose first X-Forwarded-For entry is believed; false for none.',
      format: 'mcp-trusted-proxies',
      default: [],
      env: 'ASCIIDOCOLLAB_MCP_TRUST_PROXY',
    },
    maxBodyReads: {
      doc: 'Request bodies over 64 KiB read at once; each is held in memory whole while it is read.',
      format: positive,
      default: 8,
      env: 'ASCIIDOCOLLAB_MCP_MAX_BODY_READS',
    },
    maxBodyReadsPerAddress: {
      doc: 'Request bodies over 64 KiB read at once from one client address.',
      format: positive,
      default: 4,
      env: 'ASCIIDOCOLLAB_MCP_MAX_BODY_READS_PER_ADDRESS',
    },
    maxBodyReadsPerPerson: {
      doc: 'Request bodies over 64 KiB read at once for one person, over all their grants and sessions.',
      format: positive,
      default: 2,
      env: 'ASCIIDOCOLLAB_MCP_MAX_BODY_READS_PER_PERSON',
    },
    requestTimeoutMs: {
      doc: 'Longest agent-interface call, in ms.',
      format: positive,
      default: 30_000,
      env: 'ASCIIDOCOLLAB_MCP_REQUEST_TIMEOUT_MS',
    },
  }, { env: environment, args: [] });
  config.validate({ allowed: 'strict' });
  const publicUrl = trimmed(config.get('publicUrl'));
  if (publicUrl === '') throw new Error('publicUrl: ASCIIDOCOLLAB_MCP_PUBLIC_URL must be set');
  const listed = config
    .get('allowedOrigins')
    .split(',')
    .map((entry) => entry.trim())
    .filter((entry) => entry !== '');
  return {
    host: config.get('host'),
    port: config.get('port'),
    agentApiUrl: trimmed(config.get('agentApiUrl')),
    agentInternalSecret: config.get('agentInternalSecret'),
    requestTimeoutMs: config.get('requestTimeoutMs'),
    server: {
      publicUrl,
      allowedOrigins: listed.length === 0 ? [publicUrl] : listed,
      maxSessions: config.get('maxSessions'),
      maxSessionsPerGrant: config.get('maxSessionsPerGrant'),
      maxSessionsPerPerson: config.get('maxSessionsPerPerson'),
      maxConcurrentRequestsPerSession: config.get('maxConcurrentRequestsPerSession'),
      maxConcurrentRequestsPerPerson: config.get('maxConcurrentRequestsPerPerson'),
      maxSubscriptionsPerSession: config.get('maxSubscriptionsPerSession'),
      sessionIdleMs: config.get('sessionIdleMs'),
      streamMaxAgeMs: config.get('streamMaxAgeMs'),
      failedAuthentication: { max: config.get('failedAuthMax'), windowMs: config.get('failedAuthWindowMs') },
      maxUploadBytes: config.get('maxUploadBytes'),
      trustedProxies: config.get('trustedProxies'),
      maxBodyReads: { total: config.get('maxBodyReads'), perAddress: config.get('maxBodyReadsPerAddress'), perPerson: config.get('maxBodyReadsPerPerson') },
    },
  };
}
