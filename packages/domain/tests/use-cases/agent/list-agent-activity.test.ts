import { AgentGrantNotFoundError, AuditLog, AuditLogId, ContentId, Document, DocumentId, FileNode, FileNodeId, FileNodeType, FilePath, ListAgentActivityUseCase, MimeType, PendingAction, PendingActionId, PermissionDeniedError, Project, ProjectName, YjsStateId } from '../../../src';
import type { ActiveProjectAgentRow, AgentActivityCursor, AgentWaitingItem, ListActiveProjectAgentsInput, ProjectId } from '../../../src';
import { InMemoryAuditLogRepository } from '../../ports/admin/in-memory-audit-log.repository';
import { InMemoryPendingActionRepository } from '../../ports/agent/in-memory-pending-action.repository';
import { InMemoryDocumentRepository } from '../../ports/file-tree/in-memory-document.repository';
import { InMemoryFileNodeRepository } from '../../ports/file-tree/in-memory-file-node.repository';
import { InMemoryProjectRepository } from '../../ports/project/in-memory-project.repository';
import { connectedAgent, NOW, oauthWorld, OTHER_USER, PROJECT, SECOND_PROJECT, USER } from './oauth-world';

const ROOT = FileNodeId.create('550e8400-e29b-41d4-a716-446655440111');
const FILE = FileNodeId.create('550e8400-e29b-41d4-a716-446655440112');
const DOCUMENT = DocumentId.create('550e8400-e29b-41d4-a716-446655440113');
const REQUEST = PendingActionId.create('550e8400-e29b-41d4-a716-446655440114');
const OTHER_GRANT = '550e8400-e29b-41d4-a716-446655440777';

/** Something waiting in a project. */
function item(kind: AgentWaitingItem['kind'], projectId: ProjectId): AgentWaitingItem {
  return { id: 'x', kind, projectId, updatedAt: NOW };
}

/** The world with one connected agent, an empty audit log, and what each project says is active now. */
async function setUp() {
  const world = await oauthWorld();
  const { grant } = await connectedAgent(world);
  const projects = new InMemoryProjectRepository();
  await projects.save(new Project(PROJECT, ProjectName.create('Book'), null, [], ROOT));
  await projects.save(new Project(SECOND_PROJECT, ProjectName.create('Articles'), null, [], ROOT));
  const auditLogs = new InMemoryAuditLogRepository();
  const documents = new InMemoryDocumentRepository();
  const fileNodes = new InMemoryFileNodeRepository();
  const pendingActions = new InMemoryPendingActionRepository();
  let sequence = 0;
  const record = async (
    action: string,
    metadata: Record<string, unknown>,
    { minutesAgo = 1, projectId = PROJECT, userId = USER, resource = ['ReviewComment', 'item'] }: { minutesAgo?: number; projectId?: ProjectId | null; userId?: typeof USER | null; resource?: [string, string] } = {},
  ): Promise<void> => {
    sequence += 1;
    const id = AuditLogId.create(`550e8400-e29b-41d4-a716-${String(sequence).padStart(12, '0')}`);
    await auditLogs.save(new AuditLog(id, userId, projectId, action, resource[0], resource[1], new Date(NOW.getTime() - minutesAgo * 60_000), metadata));
  };
  const active: ActiveProjectAgentRow[] = [];
  const asked: string[] = [];
  const waiting: AgentWaitingItem[] = [];
  const useCase = new ListAgentActivityUseCase({
    grants: world.grants,
    projects,
    members: world.members,
    documents,
    fileNodes,
    pendingActions,
    auditLogs,
    streams: world.streams,
    clock: world.clock,
    waiting: { list: async () => waiting },
    activeAgents: {
      execute: async ({ projectId }: ListActiveProjectAgentsInput) => {
        asked.push(projectId.value);
        return projectId.equals(PROJECT)
          ? { success: true as const, value: { items: active, complete: true } }
          : { success: false as const, error: new PermissionDeniedError() };
      },
    },
  });
  return {
    ...world,
    grant,
    documents,
    fileNodes,
    pendingActions,
    record,
    active,
    asked,
    waiting,
    list: (after: AgentActivityCursor | null = null, limit = 50, userId = USER, changesOnly = false) =>
      useCase.execute({ userId, grantId: grant.id, changesOnly, after, limit }),
  };
}

describe('ListAgentActivityUseCase', () => {
  it('lists what the agent did and what its user did with it, newest first', async () => {
    const world = await setUp();
    const grantId = world.grant.id.value;
    await world.record('agent.proposed', { via: 'agent', grantId, path: 'docs/intro.adoc' }, { minutesAgo: 3 });
    await world.record('agent.grant_paused', { grantId, reason: 'USER' }, { minutesAgo: 2, projectId: null });
    await world.record('agent.proposed', { via: 'agent', grantId: OTHER_GRANT });
    await world.record('agent.grant_paused', { grantId, reason: 'QUOTA' }, { projectId: null, userId: null });
    await world.record('agent.suggestion_accepted', { grantId }, { userId: OTHER_USER });
    const result = await world.list();
    if (!result.success) throw result.error;
    expect(result.value).toMatchObject({
      total: 3,
      next: null,
      items: [
        { action: 'agent.grant_paused', by: 'system', reason: 'QUOTA' },
        { action: 'agent.grant_paused', by: 'user', projectId: null, projectName: null, reason: 'USER', path: null },
        { action: 'agent.proposed', by: 'agent', projectName: 'Book', path: 'docs/intro.adoc', operation: null },
      ],
    });
  });

  describe('what a decision was about', () => {
    const DECIDED = { resource: ['PendingAction', REQUEST.value] satisfies [string, string] };

    /** The world with a file whose suggestion was accepted and a request that was rejected. */
    async function decided() {
      const world = await setUp();
      const grantId = world.grant.id.value;
      await world.fileNodes.save(new FileNode(FILE, PROJECT, ROOT, 'intro.adoc', FileNodeType.create('file'), FilePath.create('/docs/intro.adoc')));
      await world.documents.save(
        new Document(DOCUMENT, FILE, ContentId.create('550e8400-e29b-41d4-a716-446655440115'), YjsStateId.create('550e8400-e29b-41d4-a716-446655440116'), MimeType.create('text/asciidoc')),
      );
      await world.pendingActions.save(
        PendingAction.create({
          id: REQUEST,
          projectId: PROJECT,
          grantId: world.grant.id,
          requestedById: null,
          kind: 'DELETE',
          payload: { fileNodeId: FILE.value },
          effects: ['Deletes intro.adoc'],
          state: 'PENDING',
          decidedById: null,
          decidedAt: null,
          failureReason: null,
          expiresAt: new Date(NOW.getTime() + 60_000),
          createdAt: NOW,
        }),
      );
      await world.record('agent.pending_action_rejected', { grantId, kind: 'DELETE' }, { ...DECIDED, minutesAgo: 1 });
      await world.record('agent.suggestion_accepted', { grantId, documentId: DOCUMENT.value }, { minutesAgo: 2 });
      return world;
    }

    it('names the file of a suggestion and the request a person decided', async () => {
      const world = await decided();
      expect(await world.list()).toMatchObject({
        value: { items: [{ path: null, request: 'Deletes intro.adoc' }, { path: 'docs/intro.adoc', request: null }] },
      });
    });

    it('looks a file up once however many decisions were on it', async () => {
      const world = await decided();
      await world.record('agent.suggestion_rejected', { grantId: world.grant.id.value, documentId: DOCUMENT.value });
      const lookups = jest.spyOn(world.documents, 'findById');
      expect(await world.list()).toMatchObject({ success: true, value: { total: 3 } });
      expect(lookups).toHaveBeenCalledTimes(1);
    });

    it('names nothing from a project the user has left, nor what is gone', async () => {
      const world = await decided();
      await world.members.removeMember(PROJECT, USER);
      const nothing = { value: { items: [{ path: null, request: null }, { path: null, request: null }] } };
      expect(await world.list()).toMatchObject(nothing);
      const gone = await setUp();
      const grantId = gone.grant.id.value;
      await gone.record('agent.pending_action_rejected', { grantId }, DECIDED);
      await gone.record('agent.suggestion_accepted', { grantId, documentId: DOCUMENT.value });
      expect(await gone.list()).toMatchObject(nothing);
    });
  });

  it('pages without repeating an entry when the agent acts between two pages', async () => {
    const world = await setUp();
    const grantId = world.grant.id.value;
    for (const minutesAgo of [1, 2, 3]) await world.record(`step-${minutesAgo}`, { grantId }, { minutesAgo });
    const first = await world.list(null, 2);
    if (!first.success) throw first.error;
    expect(first.value.items.map(({ action }) => action)).toEqual(['step-1', 'step-2']);
    await world.record('later', { grantId }, { minutesAgo: -1 });
    const second = await world.list(first.value.next, 2);
    expect(second).toMatchObject({ success: true, value: { total: 3, next: null, items: [{ action: 'step-3' }], now: [] } });
  });

  it('says what the agent is doing now in the projects it was just active in', async () => {
    const world = await setUp();
    const row: ActiveProjectAgentRow = {
      grantId: world.grant.id,
      agentName: 'Agent',
      userName: 'User',
      own: true,
      state: 'ACTIVE',
      activity: 'READING',
      files: [],
      lastActivityAt: NOW,
      activeUntil: null,
      allowedActions: [],
    };
    world.active.push(row);
    const idle = await world.list();
    expect(idle).toMatchObject({ value: { now: [] } });
    expect(world.asked).toEqual([]);
    const grantId = world.grant.id.value;
    await world.record('agent.read', { grantId, operation: 'file' });
    await world.record('agent.read', { grantId }, { minutesAgo: 11, projectId: SECOND_PROJECT });
    const busy = await world.list();
    expect(busy).toMatchObject({ value: { now: [{ projectId: PROJECT, projectName: 'Book', agent: row }] } });
    expect(world.asked).toEqual([PROJECT.value]);
  });

  it('leaves out reads and sign-ins when only changes are asked for, and still sees the agent at work', async () => {
    const world = await setUp();
    const grantId = world.grant.id.value;
    await world.record('agent.edited', { via: 'agent', grantId }, { minutesAgo: 30 });
    const routine = ['agent.read', 'agent.token_issued', 'agent.token_refreshed', 'agent.edit_session_opened', 'agent.edit_session_changed', 'agent.edit_session_closed'];
    for (const action of routine) await world.record(action, { grantId });
    expect(await world.list(null, 50, USER, true)).toMatchObject({ value: { total: 1, items: [{ action: 'agent.edited' }] } });
    expect(world.asked).toEqual([PROJECT.value]);
    expect(await world.list()).toMatchObject({ value: { total: 7 } });
  });

  it('counts a project the agent only listens to, and leaves out one the user can no longer see', async () => {
    const world = await setUp();
    const { id: grantId, userId, agentClientId } = world.grant;
    world.streams.tryRegister({ id: 's', grantId, userId, projectId: SECOND_PROJECT, agentClientId, credentials: [], close: () => undefined }, 5);
    expect(await world.list()).toMatchObject({ success: true, value: { now: [] } });
    expect(world.asked).toEqual([SECOND_PROJECT.value]);
  });

  it('names the project with the most suggestions waiting, not counting actions', async () => {
    const world = await setUp();
    expect(await world.list()).toMatchObject({ value: { mostOpenSuggestions: null } });
    world.waiting.push(
      item('suggestion', PROJECT),
      item('pending-action', PROJECT),
      item('pending-action', PROJECT),
      item('suggestion', SECOND_PROJECT),
      item('suggestion', SECOND_PROJECT),
    );
    expect(await world.list()).toMatchObject({ value: { mostOpenSuggestions: { projectName: 'Articles', count: 2 } } });
  });

  it('answers another user’s grant as missing', async () => {
    const world = await setUp();
    const result = await world.list(null, 50, OTHER_USER);
    expect(result.success ? null : result.error).toBeInstanceOf(AgentGrantNotFoundError);
  });
});
