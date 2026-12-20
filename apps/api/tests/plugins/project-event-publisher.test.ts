import Fastify from 'fastify';
import { ProjectId } from '@asciidocollab/domain';
import type { ProjectEvent } from '@asciidocollab/domain';
import type { ProjectEventDto } from '@asciidocollab/shared';
import { fileTreeEventBusPlugin } from '../../src/plugins/file-tree-event-bus';
import { projectEventPublisherPlugin } from '../../src/plugins/project-event-publisher';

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
    { type: 'proposal-changed', proposalId: 'p1' },
    { type: 'pending-action-changed', pendingActionId: 'a1', state: 'APPROVED' },
    { type: 'agent-request', requestId: 'r1', grantId: 'g1' },
    { type: 'agent-policy-changed' },
  ])('carries a $type event to the project’s stream unchanged', async (event) => {
    const app = await buildTestServer();
    const received: ProjectEventDto[] = [];
    app.fileTreeEventBus.subscribe(PROJECT.value, (wire) => received.push(wire));
    app.projectEvents.publish(PROJECT, event);
    expect(received).toEqual([event]);
    await app.close();
  });

  it('reaches no other project', async () => {
    const app = await buildTestServer();
    const received: ProjectEventDto[] = [];
    app.fileTreeEventBus.subscribe('550e8400-e29b-41d4-a716-446655440012', (wire) => received.push(wire));
    app.projectEvents.publish(PROJECT, { type: 'agent-policy-changed' });
    expect(received).toEqual([]);
    await app.close();
  });

  it('refuses to start without the project event bus', async () => {
    const app = Fastify();
    await expect(app.register(projectEventPublisherPlugin).ready()).rejects.toThrow(/file-tree-event-bus/);
  });
});
