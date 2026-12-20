import type { AgentGrantId } from '../../value-objects/ids/agent-grant-id';

/**
 * Stored agent credentials (access and refresh tokens, kept as hashes). This holds only what ending a
 * grant needs; issuing, looking up and rotating tokens join it with the authorization server.
 */
export interface AgentTokenRepository {
  /**
   * Revokes every token of a grant, access and refresh alike, including tokens exchanged from them, so
   * none of them is accepted again whatever state the grant is later read in.
   *
   * @param grantId - The grant whose tokens end.
   * @returns How many tokens were revoked.
   * @throws {Error} Only on a storage failure.
   */
  revokeAllForGrant(grantId: AgentGrantId): Promise<number>;
}
