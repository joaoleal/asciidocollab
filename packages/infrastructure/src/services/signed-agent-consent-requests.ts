import { createHmac, timingSafeEqual } from 'node:crypto';
import type { AgentConsentRequests, AuthorizationQuery, PendingConsent, UserId } from '@asciidocollab/domain';

/** Shortest secret accepted, in bytes. */
const MIN_SECRET_BYTES = 32;

/** The query parameters an authorization request may carry, and nothing else. */
const QUERY_KEYS: ReadonlySet<string> = new Set([
  'responseType',
  'clientId',
  'redirectUri',
  'scope',
  'state',
  'codeChallenge',
  'codeChallengeMethod',
  'resource',
  'authorizationDetails',
  'dpopJkt',
]);

/** The signed payload: who may decide, what, and until when. */
interface SignedConsent {
  readonly u: string;
  readonly e: number;
  readonly c: PendingConsent;
}

/**
 * Reads an authorization query back from parsed JSON, keeping only known string members.
 *
 * @param value - The parsed `query` member.
 * @returns The query, or null when it is not an object of strings.
 */
function readQuery(value: unknown): AuthorizationQuery | null {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null;
  const query: Record<string, string> = {};
  for (const [key, member] of Object.entries(value)) {
    if (!QUERY_KEYS.has(key) || typeof member !== 'string') return null;
    query[key] = member;
  }
  return query;
}

/**
 * Reads the pending consent back from parsed JSON.
 *
 * @param value - The parsed `c` member.
 * @returns The consent, or null when it has neither known shape.
 */
function readConsent(value: unknown): PendingConsent | null {
  if (value === null || typeof value !== 'object') return null;
  const kind: unknown = Reflect.get(value, 'kind');
  if (kind === 'device') {
    const id: unknown = Reflect.get(value, 'deviceAuthorizationId');
    return typeof id === 'string' ? { kind, deviceAuthorizationId: id } : null;
  }
  if (kind !== 'authorize') return null;
  const query = readQuery(Reflect.get(value, 'query'));
  return query === null ? null : { kind, query };
}

/**
 * Keeps consent requests in the request id itself: the payload (user, expiry, what is decided) in
 * base64url JSON, followed by an HMAC-SHA256 over it under a key derived from the instance secret. No
 * row is stored, so any API process finds a request another one opened; a forged, altered, expired or
 * other user's id is never found. The payload is readable by its holder, who sent its content anyway.
 */
export class SignedAgentConsentRequests implements AgentConsentRequests {
  private readonly key: Buffer;

  /**
   * @param secret - The instance's agent secret, at least 32 bytes; identical on every API process.
   * @throws {Error} When the secret is shorter than 32 bytes.
   */
  constructor(secret: string | Buffer) {
    const bytes = Buffer.from(secret);
    if (bytes.length < MIN_SECRET_BYTES) throw new Error('The consent request secret must be at least 32 bytes');
    // A key of its own, so a consent request id can never be mistaken for a nonce or the reverse.
    this.key = createHmac('sha256', bytes).update('agent-consent-request').digest();
  }

  /**
   * @param userId - The signed-in user the page is shown to.
   * @param consent - What is being decided.
   * @param expiresAt - When the request stops being found.
   * @returns The signed request id.
   */
  async open(userId: UserId, consent: PendingConsent, expiresAt: Date): Promise<string> {
    const signed: SignedConsent = { u: userId.value, e: expiresAt.getTime(), c: consent };
    const payload = Buffer.from(JSON.stringify(signed)).toString('base64url');
    return `${payload}.${this.mac(payload).toString('base64url')}`;
  }

  /**
   * @param requestId - The id the page sent.
   * @param userId - The signed-in user deciding.
   * @param at - The time of the lookup.
   * @returns What is decided, or null for a forged, altered, expired or other user's id.
   */
  async find(requestId: string, userId: UserId, at: Date): Promise<PendingConsent | null> {
    const [payload, mac, ...rest] = requestId.split('.');
    if (payload === undefined || mac === undefined || rest.length > 0) return null;
    const presented = Buffer.from(mac, 'base64url');
    const expected = this.mac(payload);
    if (presented.length !== expected.length || !timingSafeEqual(presented, expected)) return null;
    let parsed: unknown;
    try {
      parsed = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    } catch {
      return null;
    }
    if (parsed === null || typeof parsed !== 'object') return null;
    const user: unknown = Reflect.get(parsed, 'u');
    const expiry: unknown = Reflect.get(parsed, 'e');
    if (user !== userId.value || typeof expiry !== 'number' || expiry <= at.getTime()) return null;
    return readConsent(Reflect.get(parsed, 'c'));
  }

  /**
   * Signs a payload.
   *
   * @param payload - The base64url payload.
   * @returns Its HMAC-SHA256 under the consent key.
   */
  private mac(payload: string): Buffer {
    return createHmac('sha256', this.key).update(payload).digest();
  }
}
