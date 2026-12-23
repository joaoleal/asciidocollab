import type { AgentScope, AgentTokenAudience } from '@asciidocollab/primitives';
import type { AgentClientId } from '../../value-objects/ids/agent-client-id';
import type { AgentGrantId } from '../../value-objects/ids/agent-grant-id';
import type { ProjectId } from '../../value-objects/ids/project-id';
import type { UserId } from '../../value-objects/ids/user-id';

/** What the user consented to, kept with the code for the audit trail. */
export interface AgentConsentedAccess {
  /** The scopes granted. */
  readonly scopes: readonly AgentScope[];
  /** The projects granted. */
  readonly projectIds: readonly ProjectId[];
  /** The path patterns granted; empty for every path. */
  readonly pathPatterns: readonly string[];
  /** When the grant ends. */
  readonly expiresAt: Date;
}

/** One authorization code, stored as a hash. */
export interface AgentAuthorizationCodeRecord {
  /** Row id. */
  readonly id: string;
  /** Hex SHA-256 of the code. */
  readonly codeHash: string;
  /** The client the code was issued to. */
  readonly agentClientId: AgentClientId;
  /** The user who consented. */
  readonly userId: UserId;
  /** The grant the consent created; revoked if the code is presented a second time. */
  readonly grantId: AgentGrantId;
  /** What was consented to. */
  readonly requested: AgentConsentedAccess;
  /** The redirect URI the code was sent to; the exchange must name the same one. */
  readonly redirectUri: string;
  /** The PKCE S256 challenge. */
  readonly codeChallenge: string;
  /** The DPoP key the client committed to at authorization, if it did. */
  readonly dpopJkt: string | null;
  /** The interface the tokens will be valid for. */
  readonly resource: AgentTokenAudience;
  /** When the code stops working (60 seconds after issue). */
  readonly expiresAt: Date;
  /** When it was exchanged; null until then. */
  readonly usedAt: Date | null;
}

/** What presenting an authorization code found. */
export type AuthorizationCodeConsumption =
  /** The code was unused and unexpired, and is now used; the caller issues tokens. */
  | { readonly outcome: 'consumed'; readonly code: AgentAuthorizationCodeRecord }
  /** The code had been used before; the caller revokes the grant it produced. */
  | { readonly outcome: 'reused'; readonly code: AgentAuthorizationCodeRecord }
  /** The code is unused but past its expiry. */
  | { readonly outcome: 'expired'; readonly code: AgentAuthorizationCodeRecord }
  /** No code has this hash. */
  | { readonly outcome: 'unknown' };

/**
 * Authorization codes waiting to be exchanged. `consume` is an atomic compare-and-set on `usedAt`: of
 * two exchanges racing with one code, exactly one is answered `consumed`. An exchange reads the code with
 * `findByHash` first and consumes it only once every binding has been checked, so a request that fails
 * them leaves the code to the client it was issued for.
 */
export interface AgentAuthorizationCodeRepository {
  /**
   * Stores a newly issued code.
   *
   * @param code - The code's record.
   * @returns Resolves once stored.
   * @throws {Error} If the hash is already stored, or on a storage failure.
   */
  save(code: AgentAuthorizationCodeRecord): Promise<void>;

  /**
   * Reads a code without using it.
   *
   * @param codeHash - Hex SHA-256 of the presented code.
   * @returns The stored record, used or not, expired or not; null when no code has this hash.
   * @throws {Error} Only on a storage failure.
   */
  findByHash(codeHash: string): Promise<AgentAuthorizationCodeRecord | null>;

  /**
   * Uses a code once, atomically.
   *
   * @param codeHash - Hex SHA-256 of the presented code.
   * @param at - When it is presented; a code expiring at or before it is `expired`.
   * @returns Whether it was used now, was used before, has expired, or is unknown.
   * @throws {Error} Only on a storage failure.
   */
  consume(codeHash: string, at: Date): Promise<AuthorizationCodeConsumption>;

  /**
   * Forgets every code that has expired.
   *
   * @param at - The sweep's current time; codes expiring at or before it go.
   * @returns How many codes were forgotten.
   * @throws {Error} Only on a storage failure.
   */
  expireBefore(at: Date): Promise<number>;
}
