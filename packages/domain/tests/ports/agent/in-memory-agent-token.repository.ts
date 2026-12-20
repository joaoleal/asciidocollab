import type { AgentTokenRepository } from '../../../src/ports/agent/agent-token.repository';
import type { AgentGrantId } from '../../../src/value-objects/ids/agent-grant-id';

/** A stored token as the fake keeps it. */
export interface StoredAgentToken {
  /** Token row id. */
  readonly id: string;
  /** The grant it was issued under. */
  readonly grantId: string;
}

/** Tokens in memory, keyed by row id. */
export class InMemoryAgentTokenRepository implements AgentTokenRepository {
  private readonly tokens = new Map<string, StoredAgentToken>();

  /**
   * Stores a token, as issuing would.
   *
   * @param token - The token row.
   */
  add(token: StoredAgentToken): void {
    this.tokens.set(token.id, token);
  }

  /** @returns The tokens still stored. */
  all(): StoredAgentToken[] {
    return [...this.tokens.values()];
  }

  /** @inheritdoc */
  async revokeAllForGrant(grantId: AgentGrantId): Promise<number> {
    let revoked = 0;
    for (const [id, token] of this.tokens) {
      if (token.grantId === grantId.value) {
        this.tokens.delete(id);
        revoked += 1;
      }
    }
    return revoked;
  }
}
