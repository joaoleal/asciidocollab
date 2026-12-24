import type { AgentGrantProjectRemovedReason, AgentGrantRevokedReason } from '@asciidocollab/primitives';
import { AgentGrant } from '../../../src/entities/agent/agent-grant';
import { Timestamps } from '../../../src/value-objects/common/timestamps';
import { AgentClientId } from '../../../src/value-objects/ids/agent-client-id';
import { AgentGrantId } from '../../../src/value-objects/ids/agent-grant-id';
import { ProjectId } from '../../../src/value-objects/ids/project-id';
import { UserId } from '../../../src/value-objects/ids/user-id';
import { AgentGrantRepository } from '../../../src/ports/agent/agent-grant.repository';

/** In-memory `AgentGrantRepository`; entities are immutable, so storing the instance is safe. */
export class InMemoryAgentGrantRepository implements AgentGrantRepository {
  private readonly storage = new Map<string, AgentGrant>();

  async save(grant: AgentGrant): Promise<void> {
    const stored = this.storage.get(grant.id.value);
    if (stored?.state === 'REVOKED') return;
    // A project row once removed stays removed, whatever copy is saved.
    let kept = grant;
    for (const row of stored?.projects ?? []) {
      if (row.removedReason !== null && kept.coversProject(row.projectId)) {
        kept = kept.removeProject(row.projectId, row.removedReason, row.removedAt ?? grant.updatedAt);
      }
    }
    this.storage.set(grant.id.value, kept);
  }

  async change(id: AgentGrantId, apply: (stored: AgentGrant) => AgentGrant): Promise<AgentGrant | null> {
    const stored = this.storage.get(id.value);
    if (stored === undefined) return null;
    const changed = apply(stored);
    this.storage.set(id.value, changed);
    return changed;
  }

  async listForClient(agentClientId: AgentClientId): Promise<AgentGrant[]> {
    return [...this.storage.values()].filter((grant) => grant.agentClientId.equals(agentClientId) && grant.state !== 'REVOKED');
  }

  async resumeQuotaPausedBefore(before: Date, at: Date): Promise<AgentGrant[]> {
    return this.changeEach(
      (grant) => grant.state === 'PAUSED' && grant.pauseReason === 'QUOTA' && grant.pausedAt !== null && grant.pausedAt.getTime() < before.getTime(),
      (grant) => grant.resume(at),
    );
  }

  async recordUse(id: AgentGrantId, at: Date): Promise<void> {
    const stored = this.storage.get(id.value);
    if (stored === undefined || stored.state === 'REVOKED' || stored.lastUsedAt.getTime() >= at.getTime()) return;
    const data = {
      id: stored.id,
      userId: stored.userId,
      agentClientId: stored.agentClientId,
      scopes: stored.scopes,
      pathPatterns: stored.pathPatterns.map((pattern) => pattern.value),
      allowRequestsFromEditors: stored.allowRequestsFromEditors,
      expiresAt: stored.expiresAt,
      lastUsedAt: at,
      state: stored.state,
      pauseReason: stored.pauseReason,
      pausedAt: stored.pausedAt,
      revokedReason: stored.revokedReason,
      quotas: stored.quotas,
      projects: stored.projects,
    };
    this.storage.set(id.value, AgentGrant.create(data, new Timestamps(stored.createdAt, stored.updatedAt)));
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

  async listLiveForProject(projectId: ProjectId): Promise<AgentGrant[]> {
    return [...this.storage.values()]
      .filter((grant) => grant.state !== 'REVOKED' && grant.coversProject(projectId))
      .toSorted((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
  }

  async revokeAllForUser(userId: UserId, reason: AgentGrantRevokedReason, at: Date): Promise<AgentGrant[]> {
    return this.changeEach(
      (grant) => grant.userId.equals(userId) && grant.state !== 'REVOKED',
      (grant) => grant.revoke(reason, at),
    );
  }

  async revokeListedForUser(
    userId: UserId,
    listed: ReadonlyArray<{ readonly id: AgentGrantId; readonly updatedAt: Date }>,
    reason: AgentGrantRevokedReason,
    at: Date,
  ): Promise<AgentGrant[] | null> {
    const live = [...this.storage.values()].filter((grant) => grant.userId.equals(userId) && grant.state !== 'REVOKED');
    const current =
      live.length === listed.length &&
      new Set(listed.map((item) => item.id.value)).size === listed.length &&
      listed.every((item) =>
        live.some((grant) => grant.id.equals(item.id) && grant.updatedAt.getTime() === item.updatedAt.getTime()),
      );
    if (!current) return null;
    return this.changeEach(
      (grant) => listed.some((item) => item.id.equals(grant.id)),
      (grant) => grant.revoke(reason, at),
    );
  }

  async markProjectRemoved(
    userId: UserId | null,
    projectId: ProjectId,
    reason: AgentGrantProjectRemovedReason,
    at: Date,
  ): Promise<AgentGrant[]> {
    return this.changeEach(
      (grant) => (userId === null || grant.userId.equals(userId)) && grant.coversProject(projectId),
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
