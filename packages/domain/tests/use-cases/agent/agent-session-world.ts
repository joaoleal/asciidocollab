import {
  AgentGrant,
  AgentGrantId,
  CloseEditSession,
  Email,
  ListFilePresence,
  OpenEditSession,
  ReadFileChanges,
  ReportConcurrentChanges,
  Timestamps,
  UpdateEditSession,
  User,
  UserId,
  YjsStateId,
} from '../../../src';
import type { AgentSessionDependencies, FileNodeId, LiveDocumentKey, ProjectId } from '../../../src';
import { InMemoryUserRepository } from '../../ports/user/in-memory-user.repository';
import { NOW, PROJECT, readWorld, USER, uuid, type ReadWorld, type ReadWorldSetup } from './agent-read-world';

export const OTHER_GRANT = AgentGrantId.create('550e8400-e29b-41d4-a716-446655440032');
export const COLLEAGUE = UserId.create('550e8400-e29b-41d4-a716-446655440005');
export const REQUEST = { principal: { grantId: AgentGrantId.create('550e8400-e29b-41d4-a716-446655440031') } };
export const OTHER_REQUEST = { principal: { grantId: OTHER_GRANT } };
export const CHAPTER = '= Book\n\n== One\n\nFirst text.\n\n== Two\n\nSecond text.';

/** The read world with a chapter and a second agent, and everything edit sessions touch. */
export interface SessionWorld extends ReadWorld {
  readonly users: InMemoryUserRepository;
  readonly edits: AgentSessionDependencies;
  readonly open: OpenEditSession;
  readonly update: UpdateEditSession;
  readonly close: CloseEditSession;
  readonly report: ReportConcurrentChanges;
  readonly changes: ReadFileChanges;
  readonly presence: ListFilePresence;
  readonly chapter: FileNodeId;
  readonly chapterText: LiveDocumentKey;
}

/**
 * Names the live document of a file the world seeded.
 *
 * @param projectId - The file's project.
 * @param seq - The number the file was seeded with.
 * @returns Its key on the live side.
 */
export function liveDocument(projectId: ProjectId, seq: number): LiveDocumentKey {
  return { projectId, yjsStateId: YjsStateId.create(uuid(seq + 1)) };
}

/**
 * Builds the world with one chapter in the first project and two agents of the same person.
 *
 * @param setup - Overrides for the first agent's grant, the role and the policy.
 * @returns The stores and the edit session use cases.
 */
export async function sessionWorld(setup: ReadWorldSetup = {}): Promise<SessionWorld> {
  const world = await readWorld(setup);
  const first = await world.grants.findById(REQUEST.principal.grantId);
  if (first === null) throw new Error('the world has no grant');
  const { userId, agentClientId, expiresAt, lastUsedAt, quotas, projects } = first;
  await world.grants.save(
    AgentGrant.create(
      {
        id: OTHER_GRANT,
        userId,
        agentClientId,
        scopes: ['files:read', 'files:write', 'review:write'],
        pathPatterns: [],
        allowRequestsFromEditors: false,
        expiresAt,
        lastUsedAt,
        state: 'ACTIVE',
        pauseReason: null,
        pausedAt: null,
        revokedReason: null,
        quotas,
        projects,
      },
      new Timestamps(NOW, NOW),
    ),
  );
  const users = new InMemoryUserRepository();
  await users.save(new User(USER, Email.create('ann@example.com'), 'Ann', 'hash', [], null, null));
  await users.save(new User(COLLEAGUE, Email.create('bo@example.com'), 'Bo', 'hash', [], null, null));
  const edits: AgentSessionDependencies = { ...world.dependencies, sessions: world.sessions, users, documents: world.documents, clients: world.clients, collabDeadlineMs: 5000 };
  const chapter = await world.textFile(PROJECT, 'chapters/one.adoc', CHAPTER, 500);
  return {
    ...world,
    users,
    edits,
    open: new OpenEditSession(edits),
    update: new UpdateEditSession(edits),
    close: new CloseEditSession(edits),
    report: new ReportConcurrentChanges(edits),
    changes: new ReadFileChanges(edits),
    presence: new ListFilePresence(edits),
    chapter,
    chapterText: liveDocument(PROJECT, 500),
  };
}
