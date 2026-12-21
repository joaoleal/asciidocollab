import { AUDIT_AGENT_PENDING_ACTION_REQUESTED } from '../../../src/audit-actions';
import type { CreatePendingActionInput } from '../../../src';
import { GRANT, NOW, PROJECT, USER } from './agent-read-world';
import { editWorld, type EditWorld } from './agent-edit-world';
import { EDITOR } from '../review/decision-world';

const PAYLOAD = { fileNodeId: 'f1', edits: [{ expected: 'a', replacement: 'b' }] };
const EFFECTS = ['Changes docs/a.adoc in 1 place.', 'Line 3: replaces “a” with “b”'];

async function request(world: EditWorld, overrides: Partial<CreatePendingActionInput> = {}) {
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

describe('CreatePendingAction', () => {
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
