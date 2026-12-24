import convict from 'convict';
import { isIP } from 'node:net';

/**
 * Custom convict format for hostname validation.
 */
convict.addFormat({
  name: 'hostname',
  validate: (value: unknown) => {
    if (typeof value !== 'string') {
      throw new TypeError('must be a string');
    }
    if (value.length === 0) {
      return; // empty string is valid (means bind to all interfaces)
    }
    const hostnameRegex = /^(([a-zA-Z0-9]|[a-zA-Z0-9][a-zA-Z0-9-]*[a-zA-Z0-9])\.)*([A-Za-z0-9]|[A-Za-z0-9][A-Za-z0-9-]*[A-Za-z0-9])$/;
    if (!hostnameRegex.test(value) && value !== '0.0.0.0' && value !== 'localhost') {
      throw new Error(`must be a valid hostname, got "${value}"`);
    }
  },
});

/**
 * Custom convict format for a strictly-positive integer (>= 1).
 *
 * Unlike the built-in `int`/`integer` formats, this rejects 0 and negatives —
 * used for retention/window/interval settings where a non-positive value would
 * silently disable the behaviour (e.g. A zero coalescing window blacks out all
 * auth-attempt telemetry). `coerce` parses the string env vars convict supplies.
 */
convict.addFormat({
  name: 'positive-int',
  coerce: (value: unknown) => (typeof value === 'string' ? Number(value) : value),
  validate: (value: unknown) => {
    if (typeof value !== 'number' || !Number.isInteger(value) || value < 1) {
      throw new Error(`must be an integer >= 1, got ${String(value)}`);
    }
  },
});

/**
 * Custom convict format for required string validation.
 *
 * Rejects null (unset) and empty strings. When used with `default: null`,
 * convict's `config.validate()` will fail if the env var is not set.
 */
convict.addFormat({
  name: 'required-string',
  validate: (value: unknown) => {
    if (value === null || value === undefined) {
      throw new TypeError('must be set via environment variable');
    }
    if (typeof value !== 'string') {
      throw new TypeError('must be a string');
    }
    if (value.length === 0) {
      throw new TypeError('must not be empty');
    }
  },
});

/**
 * Custom convict format for a base64-encoded 32-byte key.
 *
 * Mirrors the runtime guard in SessionEncryption (the infrastructure package) so a
 * wrong-length or malformed session encryption key is rejected at config load. The server
 * then fails fast at startup with an operator-facing error, instead of booting and later
 * throwing the same "must be a base64-encoded 32-byte string" at the first user who triggers
 * a session, such as the first-admin account-setup submit, where it would surface as a
 * baffling error under the sign-up form. Like `required-string`, this also rejects a
 * null/unset or empty value, so the key remains required.
 */
convict.addFormat({
  name: 'base64-32byte-key',
  validate: (value: unknown) => {
    if (value === null || value === undefined) {
      throw new TypeError('must be set via environment variable');
    }
    if (typeof value !== 'string') {
      throw new TypeError('must be a string');
    }
    if (value.length === 0) {
      throw new TypeError('must not be empty');
    }
    // Validate the alphabet before decoding: Buffer.from silently drops characters outside the
    // base64 alphabet, so an otherwise-malformed key could coincidentally decode to 32 bytes and
    // slip through the length check below.
    if (!/^[A-Za-z0-9+/]*={0,2}$/.test(value)) {
      throw new Error('must be a base64-encoded 32-byte string (e.g. openssl rand -base64 32)');
    }
    if (Buffer.from(value, 'base64').length !== 32) {
      throw new Error('must be a base64-encoded 32-byte string (e.g. openssl rand -base64 32)');
    }
  },
});

/**
 * Custom convict format for an OPTIONAL base64-encoded 32-byte key.
 *
 * Same shape check as the `base64-32byte-key` format above, but an empty value is valid — used for a key
 * that is only conditionally required (e.g. the git OAuth state-encryption key, needed only once an
 * operator configures at least one provider's `clientId`). That cross-field invariant is enforced
 * separately, not by this format: a format validator sees only its own field's value, never its
 * siblings.
 */
convict.addFormat({
  name: 'optional-base64-32byte-key',
  validate: (value: unknown) => {
    if (value === null || value === undefined || value === '') {
      return;
    }
    if (typeof value !== 'string') {
      throw new TypeError('must be a string');
    }
    // Validate the alphabet before decoding: Buffer.from silently drops characters outside the
    // base64 alphabet, so an otherwise-malformed key could coincidentally decode to 32 bytes and
    // slip through the length check below.
    if (!/^[A-Za-z0-9+/]*={0,2}$/.test(value)) {
      throw new Error('must be a base64-encoded 32-byte string (e.g. openssl rand -base64 32)');
    }
    if (Buffer.from(value, 'base64').length !== 32) {
      throw new Error('must be a base64-encoded 32-byte string (e.g. openssl rand -base64 32)');
    }
  },
});

/**
 * Custom convict format for a comma-separated list of strings.
 *
 * Environment variables carry a single string, so array-valued fields (e.g. the git
 * egress host allowlist) need `coerce` to split "a.com,b.com" into `['a.com', 'b.com']`.
 * A programmatic/config-file default is already an array and passes through `coerce`
 * unchanged (it only touches strings). Entries are trimmed; empty entries (an empty
 * string, or a trailing/doubled comma) are dropped.
 */
convict.addFormat({
  name: 'comma-separated-strings',
  coerce: (value: unknown) => {
    if (typeof value !== 'string') {
      return value;
    }
    return value
      .split(',')
      .map((entry) => entry.trim())
      .filter((entry) => entry.length > 0);
  },
  validate: (value: unknown) => {
    if (!Array.isArray(value)) {
      throw new TypeError('must be an array of strings');
    }
    for (const entry of value) {
      if (typeof entry !== 'string' || entry.length === 0) {
        throw new TypeError('must be an array of non-empty strings');
      }
    }
  },
});

/**
 * Custom convict format for a whole percentage from 1 to 100.
 *
 * Used for shares such as the agent deletion threshold, where 0 would send every edit to approval and
 * anything above 100 could never be reached.
 */
convict.addFormat({
  name: 'percent-int',
  coerce: (value: unknown) => (typeof value === 'string' ? Number(value) : value),
  validate: (value: unknown) => {
    if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > 100) {
      throw new Error(`must be an integer from 1 to 100, got ${String(value)}`);
    }
  },
});

/**
 * Custom convict format for how many records one statement handles, from 1 to 10,000.
 *
 * PostgreSQL takes at most 65,535 parameters in a statement and the driver may take fewer; a record needs up to two.
 */
convict.addFormat({
  name: 'batch-size',
  coerce: (value: unknown) => (typeof value === 'string' ? Number(value) : value),
  validate: (value: unknown) => {
    if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > 10_000) {
      throw new Error(`must be an integer from 1 to 10000, got ${String(value)}`);
    }
  },
});

/**
 * Custom convict format for the secret the MCP server proves itself with: empty (unset), or at least 32
 * characters an HTTP header can carry.
 *
 * Whether it may be empty depends on the environment, which a per-field format cannot see; loading the
 * config refuses an empty one in production.
 */
convict.addFormat({
  name: 'agent-internal-secret',
  validate: (value: unknown) => {
    if (typeof value !== 'string') {
      throw new TypeError('must be a string');
    }
    if (value.length > 0 && value.length < 32) {
      throw new Error('must be at least 32 characters (e.g. openssl rand -base64 32)');
    }
    if (!/^[\u0021-\u007E]*$/.test(value)) {
      throw new Error('must be printable ASCII characters without spaces (e.g. openssl rand -base64 32)');
    }
  },
});

/**
 * Tells whether one entry of a proxy list is an IPv4 or IPv6 address or a CIDR range of one.
 *
 * @param entry - The trimmed entry.
 * @returns Whether it names an address or a range.
 */
function isAddressOrRange(entry: string): boolean {
  const [address, prefix, ...rest] = entry.split('/');
  if (address === undefined || rest.length > 0) return false;
  const family = isIP(address);
  if (family === 0) return false;
  if (prefix === undefined) return true;
  if (!/^\d{1,3}$/.test(prefix)) return false;
  return Number(prefix) <= (family === 4 ? 32 : 128);
}

const TRUST_PROXY_ERROR = 'must be true, false, or addresses and CIDR ranges separated by commas';

/**
 * Custom convict format for whose `X-Forwarded-*` headers the API believes.
 *
 * `true` trusts every caller, `false` (or empty) none, and a comma-separated list of addresses and CIDR ranges
 * only callers connecting from them, so a deployment can trust its edge proxy without trusting every
 * neighbour on the network. A name is refused rather than resolved: the trust decision is made per request
 * against the connecting address, and a name could start meaning another container.
 */
convict.addFormat({
  name: 'trust-proxy',
  coerce: (value: unknown) => {
    if (typeof value !== 'string') return value;
    const trimmed = value.trim();
    if (trimmed === 'true') return true;
    if (trimmed === 'false' || trimmed === '') return false;
    return trimmed
      .split(',')
      .map((entry) => entry.trim())
      .filter((entry) => entry.length > 0);
  },
  validate: (value: unknown) => {
    if (typeof value === 'boolean') return;
    if (!Array.isArray(value) || value.length === 0) throw new Error(TRUST_PROXY_ERROR);
    for (const entry of value) {
      if (typeof entry !== 'string' || !isAddressOrRange(entry)) throw new Error(`${TRUST_PROXY_ERROR}, got "${String(entry)}"`);
    }
  },
});

const ADDRESS_LIST_ERROR = 'must be addresses and CIDR ranges separated by commas';

/**
 * Custom convict format for a list of addresses and CIDR ranges, such as the MCP servers whose forwarded client
 * address the agent interface's failure counting believes. Empty means none. A name is refused rather than
 * resolved, for the reason given for `trust-proxy`.
 */
convict.addFormat({
  name: 'address-list',
  coerce: (value: unknown) => {
    if (typeof value !== 'string') return value;
    return value
      .split(',')
      .map((entry) => entry.trim())
      .filter((entry) => entry.length > 0);
  },
  validate: (value: unknown) => {
    if (!Array.isArray(value)) throw new Error(ADDRESS_LIST_ERROR);
    for (const entry of value) {
      if (typeof entry !== 'string' || !isAddressOrRange(entry)) throw new Error(`${ADDRESS_LIST_ERROR}, got "${String(entry)}"`);
    }
  },
});
