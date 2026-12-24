import { AgentGrantNotFoundError, AuditLog, AuditLogId, FileNodeId, ListAgentActivityUseCase, PermissionDeniedError, Project, ProjectName } from '../../../src';
import type { ActiveProjectAgentRow, AgentActivityCursor, AgentWaitingItem, ListActiveProjectAgentsInput, ProjectId } from '../../../src';
import { InMemoryAuditLogRepository } from '../../ports/admin/in-memory-audit-log.repository';
import { InMemoryProjectRepository } from '../../ports/project/in-memory-project.repository';
import { connectedAgent, NOW, oauthWorld, OTHER_USER, PROJECT, SECOND_PROJECT, USER } from './oauth-world';

const ROOT = FileNodeId.create('550e8400-e29b-41d4-a716-446655440111');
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
  let sequence = 0;
  const record = async (
    action: string,
    metadata: Record<string, unknown>,
    { minutesAgo = 1, projectId = PROJECT, userId = USER }: { minutesAgo?: number; projectId?: ProjectId | null; userId?: typeof USER | null } = {},
  ): Promise<void> => {
    sequence += 1;
    const id = AuditLogId.create(`550e8400-e29b-41d4-a716-${String(sequence).padStart(12, '0')}`);
    await auditLogs.save(new AuditLog(id, userId, projectId, action, 'ReviewComment', 'item', new Date(NOW.getTime() - minutesAgo * 60_000), metadata));
  };
  const active: ActiveProjectAgentRow[] = [];
  const asked: string[] = [];
  const waiting: AgentWaitingItem[] = [];
  const useCase = new ListAgentActivityUseCase({
    grants: world.grants,
    projects,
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
