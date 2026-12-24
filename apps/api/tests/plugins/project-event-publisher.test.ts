import Fastify from 'fastify';
import { ProjectId } from '@asciidocollab/domain';
import type { ProjectEvent } from '@asciidocollab/domain';
import { fileTreeEventBusPlugin } from '../../src/plugins/file-tree-event-bus';
import { projectEventPublisherPlugin, toBrowserEvent, toDomainEvent } from '../../src/plugins/project-event-publisher';
import type { ProjectBusEvent } from '../../src/plugins/project-event-publisher';

const PROJECT = ProjectId.create('550e8400-e29b-41d4-a716-446655440011');

async function buildTestServer() {
  const app = Fastify();
  await app.register(fileTreeEventBusPlugin);
  await app.register(projectEventPublisherPlugin);
  await app.ready();
  return app;
}

describe('project event publisher', () => {
  it.each<ProjectEvent>([
    { type: 'content-changed', fileNodeId: 'f1' },
    { type: 'review-items-changed', documentId: null },
    { type: 'proposal-changed', proposalId: 'p1', grantId: 'g1', suggestionIds: ['s1'], reason: 'Too long' },
    { type: 'pending-action-changed', pendingActionId: 'a1', state: 'APPROVED', grantId: 'g1' },
    { type: 'agent-request', requestId: 'r1', grantId: 'g1', threadId: 't1', from: { displayName: 'Ana', kind: 'person' }, text: 'Fix it' },
    { type: 'agent-policy-changed' },
    { type: 'agents-changed' },
    { type: 'agent-file-changed', change: 'deleted', fileNodeId: 'f1', grantId: 'g1', approved: false },
    { type: 'members-changed' },
  ])('carries a $type event to the project’s listeners unchanged', async (event) => {
    const app = await buildTestServer();
    const received: ProjectBusEvent[] = [];
    app.fileTreeEventBus.subscribe(PROJECT.value, (event) => received.push(event));
    app.projectEvents.publish(PROJECT, event);
    expect(received).toEqual([event]);
    await app.close();
  });

  it('reads every published event back as the domain event, and browser-only events as null', async () => {
    const app = await buildTestServer();
    const received: ProjectBusEvent[] = [];
    app.fileTreeEventBus.subscribe(PROJECT.value, (event) => received.push(event));
    const events: ProjectEvent[] = [
      { type: 'content-changed', fileNodeId: 'f1' },
      { type: 'review-items-changed', documentId: 'd1' },
      { type: 'proposal-changed', proposalId: 'p1', grantId: null, suggestionIds: [], reason: null },
      { type: 'pending-action-changed', pendingActionId: 'a1', state: 'PENDING', grantId: 'g1' },
      { type: 'agent-request', requestId: 'r1', grantId: 'g1', threadId: 't1', from: { displayName: 'Bo', kind: 'agent' }, text: 'x' },
      { type: 'agent-policy-changed' },
      { type: 'agents-changed' },
      { type: 'agent-file-changed', change: 'moved', fileNodeId: 'f1', grantId: 'g1', approved: true },
    ];
    for (const event of events) app.projectEvents.publish(PROJECT, event);
    expect(received.map((event) => toDomainEvent(event))).toEqual(events);
    expect(toDomainEvent({ type: 'tree-changed' })).toBeNull();
    expect(toDomainEvent({ type: 'main-file-changed', mainFileNodeId: null })).toBeNull();
    await app.close();
  });

  it('tells browsers that agents changed without naming whose access was changed', () => {
    expect(toBrowserEvent({ type: 'agents-changed', accessChangedGrantId: 'g1' })).toEqual({ type: 'agents-changed' });
  });

  it('gives browsers the identifiers of a request and of a rejected proposal, and none of the words', () => {
    expect(toBrowserEvent({ type: 'proposal-changed', proposalId: 'p1', grantId: 'g1', suggestionIds: ['s1'], reason: 'Too long' })).toEqual({
      type: 'proposal-changed',
      proposalId: 'p1',
      grantId: 'g1',
      suggestionIds: ['s1'],
    });
    const request: ProjectEvent = {
      type: 'agent-request',
      requestId: 'r1',
      grantId: 'g1',
      threadId: 't1',
      from: { displayName: 'Ana', kind: 'person' },
      text: 'Fix it',
    };
    expect(toBrowserEvent(request)).toEqual({ type: 'agent-request', requestId: 'r1', grantId: 'g1', threadId: 't1' });
    expect(toBrowserEvent({ type: 'content-changed', fileNodeId: 'f1' })).toEqual({ type: 'content-changed', fileNodeId: 'f1' });
  });

  it('reaches no other project', async () => {
    const app = await buildTestServer();
    const received: ProjectBusEvent[] = [];
    app.fileTreeEventBus.subscribe('550e8400-e29b-41d4-a716-446655440012', (event) => received.push(event));
    app.projectEvents.publish(PROJECT, { type: 'agent-policy-changed' });
    expect(received).toEqual([]);
    await app.close();
  });

  it('refuses to start without the project event bus', async () => {
    const app = Fastify();
    await expect(app.register(projectEventPublisherPlugin).ready()).rejects.toThrow(/file-tree-event-bus/);
  });
});
