import { randomUUID } from 'node:crypto';
import { AGENT_EDIT_SESSION_LIFETIME_MS, AgentEditSession, AgentEditSessionId, AgentGrantId, FileNodeId, ProjectId, SweepAgentEditSessionsUseCase } from '../../../src';
import { InMemoryAgentEditSessionRepository } from '../../ports/agent/in-memory-agent-edit-session.repository';
import { InMemoryAgentGrantRepository } from '../../ports/agent/in-memory-agent-grant.repository';
import { InMemoryClock } from '../../ports/time/in-memory-clock';

it('deletes the sessions whose agent made no request for ten minutes', async () => {
  const clock = new InMemoryClock();
  const sessions = new InMemoryAgentEditSessionRepository(new InMemoryAgentGrantRepository());
  const grantId = AgentGrantId.create(randomUUID());
  const file = FileNodeId.create(randomUUID());
  const opening = {
    id: AgentEditSessionId.create(randomUUID()),
    grantId,
    projectId: ProjectId.create(randomUUID()),
    fileNodeIds: [file],
    lastSeen: new Map(),
    activity: 'EDITING',
  };
  await sessions.create(AgentEditSession.open(opening, clock.now()), 5);
  const sweep = new SweepAgentEditSessionsUseCase({ sessions, clock });
  clock.advance(AGENT_EDIT_SESSION_LIFETIME_MS - 1);
  expect(await sweep.execute()).toBe(0);
  clock.advance(1);
  expect(await sweep.execute()).toBe(1);
  expect(await sweep.execute()).toBe(0);
});
