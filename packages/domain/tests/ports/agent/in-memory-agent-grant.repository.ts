import type { AgentGrantProjectRemovedReason, AgentGrantRevokedReason } from '@asciidocollab/primitives';
import { AgentGrant } from '../../../src/entities/agent/agent-grant';
import { AgentGrantId } from '../../../src/value-objects/ids/agent-grant-id';
import { ProjectId } from '../../../src/value-objects/ids/project-id';
import { UserId } from '../../../src/value-objects/ids/user-id';
import { AgentGrantRepository } from '../../../src/ports/agent/agent-grant.repository';

/** In-memory `AgentGrantRepository`; entities are immutable, so storing the instance is safe. */
export class InMemoryAgentGrantRepository implements AgentGrantRepository {
  private readonly storage = new Map<string, AgentGrant>();

  async save(grant: AgentGrant): Promise<void> {
    if (this.storage.get(grant.id.value)?.state === 'REVOKED') return;
    this.storage.set(grant.id.value, grant);
  }

  async findById(id: AgentGrantId): Promise<AgentGrant | null> {
    return this.storage.get(id.value) ?? null;
  }

  async listForUser(userId: UserId): Promise<AgentGrant[]> {
    return [...this.storage.values()]
      .filter((grant) => grant.userId.equals(userId))
      .toSorted((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
  }

  async findActiveForProject(projectId: ProjectId): Promise<AgentGrant[]> {
    return [...this.storage.values()].filter((grant) => grant.state === 'ACTIVE' && grant.coversProject(projectId));
  }

  async revokeAllForUser(userId: UserId, reason: AgentGrantRevokedReason, at: Date): Promise<AgentGrant[]> {
    return this.changeEach(
      (grant) => grant.userId.equals(userId) && grant.state !== 'REVOKED',
      (grant) => grant.revoke(reason, at),
    );
  }

  async markProjectRemoved(
    userId: UserId,
    projectId: ProjectId,
    reason: AgentGrantProjectRemovedReason,
    at: Date,
  ): Promise<AgentGrant[]> {
    return this.changeEach(
      (grant) => grant.userId.equals(userId) && grant.coversProject(projectId),
      (grant) => grant.removeProject(projectId, reason, at),
    );
  }

  async expireBefore(at: Date): Promise<AgentGrant[]> {
    return this.changeEach(
      (grant) => grant.state !== 'REVOKED' && grant.expiresAt.getTime() <= at.getTime(),
      (grant) => grant.revoke('EXPIRED', at),
    );
  }

  async idleBefore(before: Date, at: Date): Promise<AgentGrant[]> {
    return this.changeEach(
      (grant) => grant.state !== 'REVOKED' && grant.lastUsedAt.getTime() < before.getTime(),
      (grant) => grant.revoke('IDLE', at),
    );
  }

  private changeEach(select: (grant: AgentGrant) => boolean, change: (grant: AgentGrant) => AgentGrant): AgentGrant[] {
    const changed: AgentGrant[] = [];
    for (const grant of this.storage.values()) {
      if (!select(grant)) continue;
      const next = change(grant);
      this.storage.set(next.id.value, next);
      changed.push(next);
    }
    return changed;
  }
}
