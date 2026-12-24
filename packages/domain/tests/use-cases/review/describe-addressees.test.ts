import { ReviewComment, ReviewCommentId, describeAddressees } from '../../../src';
import { GRANT, PROJECT, USER, uuid } from '../agent/agent-read-world';
import { EDITOR, peopleWorld } from './people-world';

describe('describeAddressees', () => {
  it('names whom an item addresses, which agents have to do with it and what became of each request', async () => {
    const world = await peopleWorld();
    const task = await world.thread(800, 'task');
    task.assign(null, null, GRANT);
    await world.reviews.update(task);
    await world.addressees.mention(task, { userId: EDITOR, agentName: null }, { userIds: [USER], grantIds: [GRANT] });
    const reply = new ReviewComment(
      ReviewCommentId.create(uuid(801)), PROJECT, world.document, task.id, 'comment', 'Hi', USER, null, null, null, null, null, null, undefined, null, null, GRANT,
    );
    await world.reviews.create(reply);

    const described = await describeAddressees(
      { mentions: world.mentions, requests: world.requests, grants: world.grants, clients: world.clients, users: world.users },
      [task, reply],
    );

    const writer = { grantId: GRANT, agentName: 'Writer', userName: 'Ana' };
    expect(described.get(task.id.value)).toEqual({
      authorAgent: null,
      assigneeAgent: writer,
      mentions: [{ kind: 'person', userId: USER, displayName: 'Ana' }, { kind: 'agent', agent: writer }],
      requests: [{ agent: writer, notDeliveredReason: 'NOT_ALLOWED', requestedByName: 'Rui' }],
    });
    expect(described.get(reply.id.value)).toEqual({ authorAgent: writer, assigneeAgent: null, mentions: [], requests: [] });
  });
});
