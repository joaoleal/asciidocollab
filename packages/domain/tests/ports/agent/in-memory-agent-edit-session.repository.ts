import type { AgentActivity } from '@asciidocollab/primitives';
import { AgentEditSession, AGENT_EDIT_SESSION_LIFETIME_MS, type AgentEditSessionData } from '../../../src/entities/agent/agent-edit-session';
import type { AgentGrant } from '../../../src/entities/agent/agent-grant';
import type { AgentEditSessionRepository } from '../../../src/ports/agent/agent-edit-session.repository';
import type { AgentGrantRepository } from '../../../src/ports/agent/agent-grant.repository';
import type { AgentWorkSelector } from '../../../src/ports/events/stream-registry';
import type { AgentEditSessionId } from '../../../src/value-objects/ids/agent-edit-session-id';
import type { AgentGrantId } from '../../../src/value-objects/ids/agent-grant-id';
import type { FileNodeId } from '../../../src/value-objects/ids/file-node-id';
import type { ProjectId } from '../../../src/value-objects/ids/project-id';

function changed(session: AgentEditSession, change: Partial<AgentEditSessionData>): AgentEditSession {
  const { id, grantId, projectId, fileNodeIds, lastSeen, activity, expiresAt, closedAt, createdAt } = session;
  return AgentEditSession.create({ id, grantId, projectId, fileNodeIds, lastSeen, activity, expiresAt, closedAt, createdAt, ...change });
}

function selects(selector: AgentWorkSelector, session: AgentEditSession, grant: AgentGrant | null): boolean {
  switch (selector.kind) {
    case 'all': {
      return true;
    }
    case 'grant': {
      return session.grantId.equals(selector.grantId);
    }
    case 'project': {
      return session.projectId.equals(selector.projectId);
    }
    case 'grantInProject': {
      return session.grantId.equals(selector.grantId) && session.projectId.equals(selector.projectId);
    }
    case 'client': {
      return grant?.agentClientId.equals(selector.agentClientId) === true;
    }
    case 'user': {
      return grant?.userId.equals(selector.userId) === true;
    }
    case 'member': {
      return grant?.userId.equals(selector.userId) === true && session.projectId.equals(selector.projectId);
    }
  }
}

/**
 * In-memory `AgentEditSessionRepository`. Every change runs without an `await` between its read and its
 * write, so on one event loop it is atomic, as the port requires.
 */
export class InMemoryAgentEditSessionRepository implements AgentEditSessionRepository {
  private readonly storage = new Map<string, AgentEditSession>();

  /**
   * @param grants - Tells whose grant a session is of, for closing a person's or a client's sessions.
   */
  constructor(private readonly grants: Pick<AgentGrantRepository, 'findById'>) {}

  async create(session: AgentEditSession, openLimit: number): Promise<boolean> {
    if (this.openOf(session.grantId, session.createdAt).length >= openLimit) return false;
    this.storage.set(session.id.value, session);
    return true;
  }

  async findOpen(grantId: AgentGrantId, id: AgentEditSessionId, now: Date): Promise<AgentEditSession | null> {
    return this.open(grantId, id, now);
  }

  async listOpen(projectId: ProjectId, now: Date): Promise<AgentEditSession[]> {
    return [...this.storage.values()]
      .filter((session) => session.projectId.equals(projectId) && session.isOpenAt(now))
      .toSorted((a, b) => b.createdAt.getTime() - a.createdAt.getTime() || a.id.value.localeCompare(b.id.value));
  }

  async renewOpen(grantId: AgentGrantId, now: Date): Promise<AgentEditSession[]> {
    const due = new Date(now.getTime() + AGENT_EDIT_SESSION_LIFETIME_MS);
    return this.openOf(grantId, now).map((session) =>
      session.expiresAt.getTime() < due.getTime() ? this.store(changed(session, { expiresAt: due })) : session,
    );
  }

  async changeActivity(grantId: AgentGrantId, id: AgentEditSessionId, activity: AgentActivity, now: Date): Promise<AgentEditSession | null> {
    const session = this.open(grantId, id, now);
    return session === null ? null : this.store(changed(session, { activity }));
  }

  async markSeen(grantId: AgentGrantId, fileNodeId: FileNodeId, version: number, now: Date): Promise<void> {
    for (const session of this.openOf(grantId, now)) {
      if (!session.covers(fileNodeId) || (session.lastSeenOf(fileNodeId) ?? -1) >= version) continue;
      this.store(changed(session, { lastSeen: new Map([...session.lastSeen, [fileNodeId.value, version]]) }));
    }
  }

  async close(grantId: AgentGrantId, id: AgentEditSessionId, now: Date): Promise<AgentEditSession | null> {
    const session = this.open(grantId, id, now);
    return session === null ? null : this.store(changed(session, { closedAt: now }));
  }

  async closeAll(selector: AgentWorkSelector, now: Date): Promise<AgentEditSession[]> {
    const grants = new Map<string, AgentGrant | null>();
    for (const { grantId } of this.storage.values()) grants.set(grantId.value, await this.grants.findById(grantId));
    return [...this.storage.values()]
      .filter((session) => session.isOpenAt(now) && selects(selector, session, grants.get(session.grantId.value) ?? null))
      .map((session) => this.store(changed(session, { closedAt: now })));
  }

  async deleteEnded(now: Date): Promise<number> {
    const ended = [...this.storage.values()].filter((session) => !session.isOpenAt(now));
    for (const { id } of ended) this.storage.delete(id.value);
    return ended.length;
  }

  private open(grantId: AgentGrantId, id: AgentEditSessionId, now: Date): AgentEditSession | null {
    return this.openOf(grantId, now).find((session) => session.id.equals(id)) ?? null;
  }

  private openOf(grantId: AgentGrantId, now: Date): AgentEditSession[] {
    return [...this.storage.values()]
      .filter((session) => session.grantId.equals(grantId) && session.isOpenAt(now))
      .toSorted((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || a.id.value.localeCompare(b.id.value));
  }

  private store(session: AgentEditSession): AgentEditSession {
    this.storage.set(session.id.value, session);
    return session;
  }
}
