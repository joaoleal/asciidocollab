import type {
  AgentTokenRecord,
  AgentTokenRepository,
  RefreshRotation,
} from '../../../src/ports/agent/agent-token.repository';
import type { AgentGrantId } from '../../../src/value-objects/ids/agent-grant-id';

/** Tokens in memory, keyed by row id. */
export class InMemoryAgentTokenRepository implements AgentTokenRepository {
  private readonly tokens = new Map<string, AgentTokenRecord>();

  /** @returns The tokens still stored, in issue order. */
  all(): AgentTokenRecord[] {
    return [...this.tokens.values()];
  }

  /** @inheritdoc */
  async save(token: AgentTokenRecord): Promise<void> {
    if (this.tokens.has(token.id) || this.find(token.tokenHash) !== null) {
      throw new Error('A token with this id or hash is already stored');
    }
    this.tokens.set(token.id, token);
  }

  /** @inheritdoc */
  async findByHash(tokenHash: string): Promise<AgentTokenRecord | null> {
    return this.find(tokenHash);
  }

  /** @inheritdoc */
  async findById(id: string): Promise<AgentTokenRecord | null> {
    return this.tokens.get(id) ?? null;
  }

  /** @inheritdoc */
  async rotateRefresh(tokenHash: string, at: Date): Promise<RefreshRotation> {
    const token = this.find(tokenHash);
    if (token?.kind !== 'REFRESH') return { outcome: 'unknown' };
    if (token.usedAt !== null) return { outcome: 'reused', token };
    if (token.expiresAt.getTime() <= at.getTime()) return { outcome: 'expired', token };
    const spent = { ...token, usedAt: new Date(at) };
    this.tokens.set(token.id, spent);
    return { outcome: 'rotated', token: spent };
  }

  /** @inheritdoc */
  async revoke(tokenHash: string): Promise<AgentTokenRecord | null> {
    const token = this.find(tokenHash);
    if (token === null) return null;
    this.remove((stored) => stored.id === token.id);
    return token;
  }

  /** @inheritdoc */
  async revokeAllForGrant(grantId: AgentGrantId): Promise<number> {
    return this.remove((token) => token.grantId.equals(grantId));
  }

  /** @inheritdoc */
  async moveRefreshExpiry(grantId: AgentGrantId, expiresAt: Date): Promise<void> {
    for (const token of this.tokens.values()) {
      if (token.kind === 'REFRESH' && token.usedAt === null && token.grantId.equals(grantId)) {
        this.tokens.set(token.id, { ...token, expiresAt });
      }
    }
  }

  /** @inheritdoc */
  async expireBefore(at: Date): Promise<number> {
    return this.remove((token) => token.expiresAt.getTime() <= at.getTime());
  }

  private find(tokenHash: string): AgentTokenRecord | null {
    return [...this.tokens.values()].find((token) => token.tokenHash === tokenHash) ?? null;
  }

  /** Removes the matching tokens and, transitively, every token exchanged from a removed one. */
  private remove(matches: (token: AgentTokenRecord) => boolean): number {
    const removed = new Set<string>();
    for (const token of this.tokens.values()) if (matches(token)) removed.add(token.id);
    let grew = true;
    while (grew) {
      grew = false;
      for (const token of this.tokens.values()) {
        if (!removed.has(token.id) && token.subjectTokenId !== null && removed.has(token.subjectTokenId)) {
          removed.add(token.id);
          grew = true;
        }
      }
    }
    for (const id of removed) this.tokens.delete(id);
    return removed.size;
  }
}
