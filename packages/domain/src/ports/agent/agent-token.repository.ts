import type { AgentTokenAudience, AgentTokenKind } from '@asciidocollab/primitives';
import type { AgentGrantId } from '../../value-objects/ids/agent-grant-id';

/** One stored agent credential. Only the SHA-256 of the token is kept; the token itself is never stored. */
export interface AgentTokenRecord {
  /** Row id; an exchanged token names the token it came from by this id. */
  readonly id: string;
  /** Hex SHA-256 of the token the agent holds. */
  readonly tokenHash: string;
  /** The grant the token was issued under. */
  readonly grantId: AgentGrantId;
  /** Access or refresh. */
  readonly kind: AgentTokenKind;
  /** The interface the token is valid for; the other refuses it. */
  readonly audience: AgentTokenAudience;
  /** The refresh rotation family: every token issued from one authorization shares it. */
  readonly familyId: string;
  /** When the token stops working. */
  readonly expiresAt: Date;
  /** For a refresh token, when it was spent on a renewal; null while unspent. */
  readonly usedAt: Date | null;
  /** For a token exchanged from another, the id of that token; revoking it revokes this one. */
  readonly subjectTokenId: string | null;
}

/** What presenting a refresh token for renewal found. */
export type RefreshRotation =
  /** The token was unspent and unexpired, and is now spent; the caller issues the replacement. */
  | { readonly outcome: 'rotated'; readonly token: AgentTokenRecord }
  /** The token had already been spent: someone holds a copy, and the caller revokes the grant. */
  | { readonly outcome: 'reused'; readonly token: AgentTokenRecord }
  /** The token is unspent but past its expiry. */
  | { readonly outcome: 'expired'; readonly token: AgentTokenRecord }
  /** No refresh token has this hash. */
  | { readonly outcome: 'unknown' };

/**
 * Stored agent credentials (access and refresh tokens, kept as hashes). Revoking a token removes it,
 * with every token exchanged from it, so a revoked token is unknown from then on.
 *
 * `rotateRefresh` is an atomic compare-and-set on `usedAt`: of two renewals racing with one refresh
 * token, on one API process or on two, exactly one is answered `rotated` and the other `reused`.
 */
export interface AgentTokenRepository {
  /**
   * Stores a newly issued token.
   *
   * @param token - The token's record; its hash must be new.
   * @returns Resolves once stored.
   * @throws {Error} If the hash or the id is already stored, or on a storage failure.
   */
  save(token: AgentTokenRecord): Promise<void>;

  /**
   * Looks a token up by the hash of what the agent presented.
   *
   * @param tokenHash - Hex SHA-256 of the presented token.
   * @returns The token, expired or not, or null when none has this hash (never issued, or revoked).
   * @throws {Error} Only on a storage failure.
   */
  findByHash(tokenHash: string): Promise<AgentTokenRecord | null>;

  /**
   * Looks a token up by its row id, as an open stream checks the tokens it was opened with.
   *
   * @param id - The token's row id.
   * @returns The token, expired or not, or null when none has this id (revoked, or forgotten after expiry).
   * @throws {Error} Only on a storage failure.
   */
  findById(id: string): Promise<AgentTokenRecord | null>;

  /**
   * Spends a refresh token for one renewal, atomically.
   *
   * @param tokenHash - Hex SHA-256 of the presented refresh token.
   * @param at - When the renewal is made; a token expiring at or before it is `expired`.
   * @returns Whether it was spent now, was spent before, has expired, or is unknown.
   * @throws {Error} Only on a storage failure.
   */
  rotateRefresh(tokenHash: string, at: Date): Promise<RefreshRotation>;

  /**
   * Revokes one token and every token exchanged from it.
   *
   * @param tokenHash - Hex SHA-256 of the token.
   * @returns The revoked token, or null when none had this hash.
   * @throws {Error} Only on a storage failure.
   */
  revoke(tokenHash: string): Promise<AgentTokenRecord | null>;

  /**
   * Revokes every token of a grant, access and refresh alike, including tokens exchanged from them, so
   * none of them is accepted again whatever state the grant is later read in.
   *
   * @param grantId - The grant whose tokens end.
   * @returns How many tokens were revoked.
   * @throws {Error} Only on a storage failure.
   */
  revokeAllForGrant(grantId: AgentGrantId): Promise<number>;

  /**
   * Moves the end of a grant's unspent refresh tokens, for when its user gives it more time: a refresh
   * token lives as long as the grant did when it was issued.
   *
   * @param grantId - The grant that ends later now.
   * @param expiresAt - When it ends.
   * @returns Resolves once stored.
   * @throws {Error} Only on a storage failure.
   */
  moveRefreshExpiry(grantId: AgentGrantId, expiresAt: Date): Promise<void>;

  /**
   * Forgets every token that has expired; an expired token is refused anyway.
   *
   * @param at - The sweep's current time; tokens expiring at or before it go.
   * @returns How many tokens were forgotten.
   * @throws {Error} Only on a storage failure.
   */
  expireBefore(at: Date): Promise<number>;
}
