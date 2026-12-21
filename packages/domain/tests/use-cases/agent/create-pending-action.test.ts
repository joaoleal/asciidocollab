import { AUDIT_AGENT_PENDING_ACTION_REQUESTED, AUDIT_AUTHZ_DENIED } from '../../../src/audit-actions';
import { AgentRefusedError, WAITING_PENDING_ACTION_BYTES_MAX, WAITING_PENDING_ACTIONS_MAX, type CreatePendingActionInput } from '../../../src';
import { GRANT, NOW, PROJECT, USER } from './agent-read-world';
import { editWorld, type EditWorld } from './agent-edit-world';
import { EDITOR } from '../review/decision-world';

const PAYLOAD = { fileNodeId: 'f1', edits: [{ expected: 'a', replacement: 'b' }] };
const EFFECTS = ['Changes docs/a.adoc in 1 place.', 'Line 3: replaces “a” with “b”'];

async function attempt(world: EditWorld, overrides: Partial<CreatePendingActionInput> = {}) {
  const grant = await world.grants.findById(GRANT);
  if (grant === null) throw new Error('no grant');
  return world.createPendingAction.execute({
    grant,
    agentName: 'Writer',
    projectId: PROJECT,
    kind: 'OVERSIZE_EDIT',
    requestedById: null,
    payload: PAYLOAD,
    effects: EFFECTS,
    ...overrides,
  });
}

async function request(world: EditWorld, overrides: Partial<CreatePendingActionInput> = {}) {
  const created = await attempt(world, overrides);
  if (!created.success) throw created.error;
  return created.value;
}

describe('CreatePendingAction', () => {
  it('turns an agent down whose waiting texts take as many bytes as one agent may keep', async () => {
    const world = await editWorld();
    const text = 'x'.repeat(WAITING_PENDING_ACTION_BYTES_MAX / 4);
    for (let index = 0; index < 3; index += 1) await request(world, { effects: [text] });
    const refused = await attempt(world, { effects: [text] });
    expect(refused).toMatchObject({ success: false, error: { refusal: { reason: 'limit', detail: expect.stringContaining(String(WAITING_PENDING_ACTION_BYTES_MAX)) } } });
    expect(await attempt(world)).toMatchObject({ success: true });
  });

  it('turns an agent down that has as much waiting as one agent may, and tells nobody', async () => {
    const world = await editWorld();
    for (let index = 0; index < WAITING_PENDING_ACTIONS_MAX; index += 1) await request(world);
    world.events.published.length = 0;

    const refused = await attempt(world, { context: { ipAddress: '203.0.113.5' } });

    expect(refused.success ? null : refused.error).toBeInstanceOf(AgentRefusedError);
    expect(refused).toMatchObject({ error: { refusal: { reason: 'limit', detail: expect.stringContaining(String(WAITING_PENDING_ACTIONS_MAX)) } } });
    expect(await world.pendingActions.countOpenForProject(PROJECT)).toBe(WAITING_PENDING_ACTIONS_MAX);
    expect(world.events.published).toEqual([]);
    const recorded = await world.audit.findAll();
    expect(recorded.filter(({ action }) => action === AUDIT_AUTHZ_DENIED)).toMatchObject([{ resourceId: GRANT.value, metadata: { reason: 'limit', origin: { ipAddress: '203.0.113.5' } } }]);
  });

  it('stores exactly what was asked with its effects, waiting for a day', async () => {
    const world = await editWorld();
    const { id } = await request(world, { requestedById: EDITOR });

    const stored = await world.pendingActions.findById(PROJECT, id);
    expect(stored).toMatchObject({ kind: 'OVERSIZE_EDIT', state: 'PENDING', payload: PAYLOAD, effects: EFFECTS, createdAt: NOW });
    expect(stored?.grantId.equals(GRANT)).toBe(true);
    expect(stored?.requestedById?.equals(EDITOR)).toBe(true);
    expect(stored?.expiresAt.getTime()).toBe(NOW.getTime() + 24 * 60 * 60 * 1000);
  });

  it('tells the project’s readers and, once, the agent’s user', async () => {
    const world = await editWorld();
    const { id } = await request(world);

    expect(world.events.published).toEqual([
      { projectId: PROJECT.value, event: { type: 'pending-action-changed', pendingActionId: id.value, state: 'PENDING', grantId: GRANT.value } },
    ]);
    const notices = await world.notifications.listForUser(USER, { unreadOnly: false, limit: 10 });
    expect(notices).toHaveLength(1);
    expect(notices[0]).toMatchObject({ kind: 'PENDING_ACTION_WAITING', text: 'Writer asks to remove a large part of a file in Book.' });
  });

  it('records who asked, for whom and for what, without the text itself', async () => {
    const world = await editWorld();
    const { id } = await request(world, { requestedById: EDITOR, context: { ipAddress: '203.0.113.5' } });

    const [entry] = await world.audit.findAll();
    expect(entry).toMatchObject({ action: AUDIT_AGENT_PENDING_ACTION_REQUESTED, resourceType: 'PendingAction', resourceId: id.value });
    expect(entry.userId?.equals(USER)).toBe(true);
    expect(entry.metadata).toMatchObject({
      via: 'agent', grantId: GRANT.value, agentName: 'Writer', kind: 'OVERSIZE_EDIT', requestedById: EDITOR.value,
    });
    expect(JSON.stringify(entry.metadata)).not.toContain('replaces');
  });

  it('still stores the action when the notice cannot be sent', async () => {
    const world = await editWorld();
    world.notifications.saveMany = async () => {
      throw new Error('notices are down');
    };
    const { id } = await request(world);

    expect(await world.pendingActions.findById(PROJECT, id)).toMatchObject({ state: 'PENDING' });
  });
});
