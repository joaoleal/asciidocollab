import type {
  AgentAuthorizationCodeRecord,
  AgentAuthorizationCodeRepository,
  AuthorizationCodeConsumption,
} from '../../../src/ports/agent/agent-authorization-code.repository';

/** Authorization codes in memory, keyed by row id. */
export class InMemoryAgentAuthorizationCodeRepository implements AgentAuthorizationCodeRepository {
  private readonly codes = new Map<string, AgentAuthorizationCodeRecord>();

  /** @returns The codes still stored. */
  all(): AgentAuthorizationCodeRecord[] {
    return [...this.codes.values()];
  }

  /** @inheritdoc */
  async save(code: AgentAuthorizationCodeRecord): Promise<void> {
    if ([...this.codes.values()].some((stored) => stored.codeHash === code.codeHash)) {
      throw new Error('A code with this hash is already stored');
    }
    this.codes.set(code.id, code);
  }

  /** @inheritdoc */
  async findByHash(codeHash: string): Promise<AgentAuthorizationCodeRecord | null> {
    return [...this.codes.values()].find((stored) => stored.codeHash === codeHash) ?? null;
  }

  /** @inheritdoc */
  async consume(codeHash: string, at: Date): Promise<AuthorizationCodeConsumption> {
    const code = [...this.codes.values()].find((stored) => stored.codeHash === codeHash);
    if (code === undefined) return { outcome: 'unknown' };
    if (code.usedAt !== null) return { outcome: 'reused', code };
    if (code.expiresAt.getTime() <= at.getTime()) return { outcome: 'expired', code };
    const used = { ...code, usedAt: new Date(at) };
    this.codes.set(code.id, used);
    return { outcome: 'consumed', code: used };
  }

  /** @inheritdoc */
  async expireBefore(at: Date): Promise<number> {
    let forgotten = 0;
    for (const [id, code] of this.codes) {
      if (code.expiresAt.getTime() <= at.getTime()) {
        this.codes.delete(id);
        forgotten += 1;
      }
    }
    return forgotten;
  }
}
