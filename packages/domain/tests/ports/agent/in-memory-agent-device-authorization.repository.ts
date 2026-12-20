import type {
  AgentDeviceAuthorizationRecord,
  AgentDeviceAuthorizationRepository,
  DevicePollPacing,
} from '../../../src/ports/agent/agent-device-authorization.repository';
import type { AgentGrantId } from '../../../src/value-objects/ids/agent-grant-id';

/** Device authorizations in memory, keyed by row id. */
export class InMemoryAgentDeviceAuthorizationRepository implements AgentDeviceAuthorizationRepository {
  private readonly authorizations = new Map<string, AgentDeviceAuthorizationRecord>();

  /** @inheritdoc */
  async save(authorization: AgentDeviceAuthorizationRecord): Promise<void> {
    const clash = [...this.authorizations.values()].some(
      (stored) =>
        stored.deviceCodeHash === authorization.deviceCodeHash || stored.userCodeHash === authorization.userCodeHash,
    );
    if (clash) throw new Error('A device authorization with this code is already stored');
    this.authorizations.set(authorization.id, authorization);
  }

  /** @inheritdoc */
  async findById(id: string): Promise<AgentDeviceAuthorizationRecord | null> {
    return this.authorizations.get(id) ?? null;
  }

  /** @inheritdoc */
  async findByDeviceCodeHash(deviceCodeHash: string): Promise<AgentDeviceAuthorizationRecord | null> {
    return [...this.authorizations.values()].find((stored) => stored.deviceCodeHash === deviceCodeHash) ?? null;
  }

  /** @inheritdoc */
  async findByUserCodeHash(userCodeHash: string): Promise<AgentDeviceAuthorizationRecord | null> {
    return [...this.authorizations.values()].find((stored) => stored.userCodeHash === userCodeHash) ?? null;
  }

  /** @inheritdoc */
  async approveOnce(id: string, grantId: AgentGrantId, at: Date): Promise<boolean> {
    return this.decide(id, at, { state: 'APPROVED', approvedGrantId: grantId });
  }

  /** @inheritdoc */
  async deny(id: string, at: Date): Promise<boolean> {
    return this.decide(id, at, { state: 'DENIED' });
  }

  /** @inheritdoc */
  async recordPoll(id: string, at: Date): Promise<DevicePollPacing> {
    const stored = this.authorizations.get(id);
    if (stored === undefined) return 'unknown';
    const last = stored.lastPolledAt;
    if (last !== null && at.getTime() - last.getTime() < stored.interval * 1000) return 'too_fast';
    this.authorizations.set(id, { ...stored, lastPolledAt: new Date(at) });
    return 'ok';
  }

  /** @inheritdoc */
  async consumeApproved(id: string): Promise<boolean> {
    if (this.authorizations.get(id)?.state !== 'APPROVED') return false;
    return this.authorizations.delete(id);
  }

  /** @inheritdoc */
  async expireBefore(at: Date): Promise<number> {
    let forgotten = 0;
    for (const [id, stored] of this.authorizations) {
      if (stored.expiresAt.getTime() <= at.getTime()) {
        this.authorizations.delete(id);
        forgotten += 1;
      }
    }
    return forgotten;
  }

  private decide(id: string, at: Date, change: Partial<AgentDeviceAuthorizationRecord>): boolean {
    const stored = this.authorizations.get(id);
    if (stored?.state !== 'PENDING' || stored.expiresAt.getTime() <= at.getTime()) return false;
    this.authorizations.set(id, { ...stored, ...change });
    return true;
  }
}
