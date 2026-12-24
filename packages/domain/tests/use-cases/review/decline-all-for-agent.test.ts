import {
  AgentGrantId,
  DeclineAllForAgentUseCase,
  ListAgentWaitingItemsUseCase,
  PendingAction,
  PendingActionId,
  ProjectMember,
  Role,
} from '../../../src';
import type { ProjectId } from '../../../src';
import { AUDIT_AGENT_PENDING_ACTION_REJECTED, AUDIT_AGENT_SUGGESTION_REJECTED } from '../../../src/audit-actions';
import { InMemoryPendingActionRepository } from '../../ports/agent/in-memory-pending-action.repository';
import { InMemoryAgentWaitingItemsRepository } from '../../ports/review/in-memory-agent-waiting-items.repository';
import { InMemoryUserRepository } from '../../ports/user/in-memory-user.repository';
import { GRANT, NOW, OTHER_PROJECT, PROJECT, USER, uuid } from '../agent/agent-read-world';
import { decisionWorld, EDITOR, VIEWER } from './decision-world';
import { makeSuggestion } from './suggestion-factory';

const TOMORROW = new Date(NOW.getTime() + 86_400_000);

function deletion(seq: number, projectId: ProjectId): PendingAction {
  return PendingAction.create({
    id: PendingActionId.create(uuid(seq)),
    projectId,
    grantId: GRANT,
    requestedById: null,
    kind: 'DELETE',
    payload: {},
    effects: ['Deletes old.adoc'],
    state: 'PENDING',
    decidedById: null,
    decidedAt: null,
    failureReason: null,
    expiresAt: TOMORROW,
    createdAt: NOW,
  });
}

/** Two suggestions and an action of one agent, spread over the two projects of its grant. */
async function setUp() {
  const world = await decisionWorld();
  const pendingActions = new InMemoryPendingActionRepository();
  const file = await world.textFile(PROJECT, 'one.adoc', 'The old text.', 500);
  const here = await world.suggest(file, 'old', 'new');
  const there = makeSuggestion({ projectId: OTHER_PROJECT, documentId: null, exact: 'x'.repeat(300), authorId: USER, grantId: GRANT, at: NOW, outcome: 'OUTDATED' });
  await world.reviews.create(there);
  const action = deletion(900, PROJECT);
  await pendingActions.save(action);
  const dependencies = {
    ...world.decide,
    projects: world.review.projects,
    fileNodes: world.fileNodes,
    proposals: world.proposals,
    users: new InMemoryUserRepository(),
    pendingActions,
    waiting: new InMemoryAgentWaitingItemsRepository(world.reviews, pendingActions),
  };
  return {
    ...world,
    file,
    here,
    there,
    action,
    pendingActions,
    list: new ListAgentWaitingItemsUseCase(dependencies),
    decline: new DeclineAllForAgentUseCase(dependencies),
  };
}

type World = Awaited<ReturnType<typeof setUp>>;

/** The list the person sees, as a request sends it back. */
async function listed(world: World, actorId = USER, projectId: ProjectId | null = null) {
  const result = await world.list.execute({ actorId, grantId: GRANT, projectId });
  if (!result.success) throw result.error;
  return result.value;
}

describe('ListAgentWaitingItemsUseCase', () => {
  it('lists everything the agent has waiting where its user may decide, with excerpts to recognise it by', async () => {
    const world = await setUp();
    const { items, total, agentName, userName } = await listed(world);
    expect({ total, agentName }).toEqual({ total: 3, agentName: 'Writer' });
    expect(userName).toBe('');
    expect(items).toHaveLength(3);
    expect(items.find(({ id }) => id === world.here.id.value)).toMatchObject({
      kind: 'suggestion', updatedAt: NOW, filePath: 'one.adoc', line: 1, operation: 'REPLACE', before: 'old', after: 'new',
    });
    const cut = items.find(({ id }) => id === world.there.id.value);
    expect(cut).toMatchObject({ kind: 'suggestion', filePath: null, before: `${'x'.repeat(200)}…` });
    expect(items.find(({ kind }) => kind === 'pending-action')).toMatchObject({ id: world.action.id.value, effects: ['Deletes old.adoc'] });
  });

  it('limits an editor of a project to that project, whoever the agent works for', async () => {
    const world = await setUp();
    const { items } = await listed(world, EDITOR, PROJECT);
    expect(items.map(({ id }) => id).toSorted()).toEqual([world.here.id.value, world.action.id.value].toSorted());
  });

  it('leaves out the projects where the agent’s user may not decide', async () => {
    const world = await setUp();
    await world.members.addMember(new ProjectMember(OTHER_PROJECT, USER, Role.create('viewer')));
    const { items } = await listed(world);
    expect(items.map(({ id }) => id)).not.toContain(world.there.id.value);
  });

  it('refuses a viewer, somebody else’s agent on the account page, and an agent that was never in the project', async () => {
    const world = await setUp();
    expect(await world.list.execute({ actorId: VIEWER, grantId: GRANT, projectId: PROJECT })).toMatchObject({ error: { name: 'PermissionDeniedError' } });
    expect(await world.list.execute({ actorId: EDITOR, grantId: GRANT, projectId: null })).toMatchObject({ error: { name: 'AgentGrantNotFoundError' } });
    const unknown = AgentGrantId.create(uuid(999));
    expect(await world.list.execute({ actorId: EDITOR, grantId: unknown, projectId: PROJECT })).toMatchObject({ error: { name: 'AgentGrantNotFoundError' } });
  });
});

describe('DeclineAllForAgentUseCase', () => {
  it('closes everything listed as rejected, changes no document, tells the agent and records each', async () => {
    const world = await setUp();
    const { items } = await listed(world);
    const result = await world.decline.execute({ actorId: USER, grantId: GRANT, projectId: null, items });
    expect(result).toEqual({ success: true, value: { suggestions: 2, pendingActions: 1 } });
    expect(await world.reviews.countOpenSuggestions(PROJECT, GRANT)).toBe(0);
    expect(await world.text(world.file)).toBe('The old text.');
    expect(await world.pendingActions.findById(PROJECT, world.action.id)).toMatchObject({ state: 'REJECTED', decidedById: USER });
    expect(world.events.published).toContainEqual({
      projectId: PROJECT.value,
      event: { type: 'pending-action-changed', pendingActionId: world.action.id.value, state: 'REJECTED', grantId: GRANT.value },
    });
    expect(world.events.published.map(({ projectId, event }) => `${projectId} ${event.type}`)).toEqual(
      expect.arrayContaining([`${PROJECT.value} review-items-changed`, `${OTHER_PROJECT.value} review-items-changed`]),
    );
    const entries = await world.audit.findAll();
    expect(entries.map(({ action, projectId, metadata }) => ({ action, projectId, grantId: metadata.grantId }))).toEqual(
      expect.arrayContaining([
        { action: AUDIT_AGENT_SUGGESTION_REJECTED, projectId: PROJECT, grantId: GRANT.value },
        { action: AUDIT_AGENT_SUGGESTION_REJECTED, projectId: OTHER_PROJECT, grantId: GRANT.value },
        { action: AUDIT_AGENT_PENDING_ACTION_REJECTED, projectId: PROJECT, grantId: GRANT.value },
      ]),
    );
  });

  it('declines nothing when the agent proposed something more in the meantime', async () => {
    const world = await setUp();
    const { items } = await listed(world);
    await world.suggest(world.file, 'text', 'words');
    const result = await world.decline.execute({ actorId: USER, grantId: GRANT, projectId: null, items });
    expect(result).toMatchObject({ success: false, error: { name: 'AgentItemsChangedError' } });
    expect(await world.reviews.countOpenSuggestions(PROJECT, GRANT)).toBe(2);
    expect(world.events.published).toEqual([]);
  });

  it('declines only in the project an editor looks at, and refuses a viewer', async () => {
    const world = await setUp();
    const { items } = await listed(world, EDITOR, PROJECT);
    expect(await world.decline.execute({ actorId: VIEWER, grantId: GRANT, projectId: PROJECT, items })).toMatchObject({ error: { name: 'PermissionDeniedError' } });
    expect(await world.decline.execute({ actorId: EDITOR, grantId: GRANT, projectId: PROJECT, items })).toMatchObject({ success: true });
    expect(await world.reviews.findSuggestions(OTHER_PROJECT, [world.there.id])).toHaveLength(1);
  });
});
