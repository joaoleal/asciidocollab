import { randomUUID } from 'node:crypto';
import type { AgentEditSession, AgentEditSessionRepository, AgentWorkSelector } from '@asciidocollab/domain';
import type {
  AgentEditSessionContractDriver,
  SessionFile,
  SessionGrant,
  SessionProject,
  SessionSelector,
  SessionSnapshot,
} from '../../../domain/tests/ports/agent/agent-edit-session-repository.contract';

/** The build of the domain the store under test is written against. */
type Domain = Pick<
  typeof import('@asciidocollab/domain'),
  'AgentClientId' | 'AgentEditSession' | 'AgentEditSessionId' | 'AgentGrantId' | 'FileNodeId' | 'ProjectId' | 'UserId'
>;

/** What the stores behind the session store already hold, by id. */
export interface SessionWorld {
  /** The two grants. */
  readonly grants: Readonly<Record<SessionGrant, string>>;
  /** The person behind each grant. */
  readonly users: Readonly<Record<SessionGrant, string>>;
  /** The projects. */
  readonly projects: Readonly<Record<SessionProject, string>>;
  /** The client of both grants. */
  readonly client: string;
}

const FILES: Readonly<Record<SessionFile, string>> = {
  a: '550e8400-e29b-41d4-a716-446655440061',
  b: '550e8400-e29b-41d4-a716-446655440062',
};

/**
 * Drives a session store through one build of the domain, so the contract itself never touches a class.
 *
 * @param domain - The build of the domain the store is written against.
 * @param repository - The store under test.
 * @param world - What the stores it depends on hold.
 * @returns The driver.
 */
export function agentEditSessionDriver(domain: Domain, repository: AgentEditSessionRepository, world: SessionWorld): AgentEditSessionContractDriver {
  const grantOf = (name: SessionGrant) => domain.AgentGrantId.create(world.grants[name]);
  const userOf = (name: SessionGrant) => domain.UserId.create(world.users[name]);
  const projectOf = (name: SessionProject) => domain.ProjectId.create(world.projects[name]);
  const sessionId = (id: string) => domain.AgentEditSessionId.create(id);
  const fileOf = (name: SessionFile) => domain.FileNodeId.create(FILES[name]);
  const snapshot = (session: AgentEditSession): SessionSnapshot => ({
    id: session.id.value,
    lastSeen: { a: session.lastSeenOf(fileOf('a')), b: session.lastSeenOf(fileOf('b')) },
    activity: session.activity,
    expiresAt: session.expiresAt,
  });
  const snapshotOrNull = (session: AgentEditSession | null): SessionSnapshot | null => (session === null ? null : snapshot(session));
  const select = (selector: SessionSelector): AgentWorkSelector => {
    switch (selector.kind) {
      case 'grant': {
        return { kind: 'grant', grantId: grantOf(selector.grant) };
      }
      case 'user': {
        return { kind: 'user', userId: userOf(selector.grant) };
      }
      case 'project': {
        return { kind: 'project', projectId: projectOf(selector.project) };
      }
      case 'member': {
        return { kind: 'member', userId: userOf(selector.grant), projectId: projectOf(selector.project) };
      }
      case 'grantInProject': {
        return { kind: 'grantInProject', grantId: grantOf(selector.grant), projectId: projectOf(selector.project) };
      }
      case 'client': {
        return { kind: 'client', agentClientId: domain.AgentClientId.create(world.client) };
      }
      case 'all': {
        return { kind: 'all' };
      }
    }
  };
  return {
    async open(grant, project, at, openLimit = 100) {
      const id = randomUUID();
      const session = domain.AgentEditSession.open(
        {
          id: sessionId(id),
          grantId: grantOf(grant),
          projectId: projectOf(project),
          fileNodeIds: [fileOf('a'), fileOf('b')],
          lastSeen: new Map([[FILES.a, 100]]),
          activity: 'EDITING',
        },
        at,
      );
      return (await repository.create(session, openLimit)) ? id : null;
    },
    find: async (grant, id, now) => snapshotOrNull(await repository.findOpen(grantOf(grant), sessionId(id), now)),
    listOpen: async (project, now) => {
      const open = await repository.listOpen(projectOf(project), now);
      return open.map(({ id }) => id.value);
    },
    renew: async (grant, now) => {
      const renewed = await repository.renewOpen(grantOf(grant), now);
      return renewed.map((session) => snapshot(session));
    },
    changeActivity: async (grant, id, activity, now) => snapshotOrNull(await repository.changeActivity(grantOf(grant), sessionId(id), activity, now)),
    markSeen: (grant, file, version, now) => repository.markSeen(grantOf(grant), fileOf(file), version, now),
    close: async (grant, id, now) => (await repository.close(grantOf(grant), sessionId(id), now)) !== null,
    closeAll: async (selector, now) => {
      const closed = await repository.closeAll(select(selector), now);
      return closed.map(({ id }) => id.value);
    },
    deleteEnded: (now) => repository.deleteEnded(now),
  };
}
