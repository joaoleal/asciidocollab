import { AgentClientId, AgentGrant, AgentGrantId, ProjectId, StopAgentWork, UserId } from '../../src';
import type { AgentRefusalReason } from '@asciidocollab/primitives';
import { InMemoryAgentGrantRepository } from '../ports/agent/in-memory-agent-grant.repository';
import { InMemoryStreamRegistry } from '../ports/events/in-memory-stream-registry';
import { InMemoryClock } from '../ports/time/in-memory-clock';
import { agentWorkWorld, sessionId } from './agent-work-world';

const NOW = new Date('2026-12-20T12:00:00Z');
const USER = UserId.create('550e8400-e29b-41d4-a716-446655440001');
const PROJECT = ProjectId.create('550e8400-e29b-41d4-a716-446655440011');
const OTHER_PROJECT = ProjectId.create('550e8400-e29b-41d4-a716-446655440012');
const CLIENT = AgentClientId.create('550e8400-e29b-41d4-a716-446655440021');
const GRANT = AgentGrantId.create('550e8400-e29b-41d4-a716-446655440031');
const OTHER_GRANT = AgentGrantId.create('550e8400-e29b-41d4-a716-446655440032');

/** Two agents of one person: the first works in both projects, the second in the first project. */
async function setUp() {
  const clock = new InMemoryClock(NOW);
  const grants = new InMemoryAgentGrantRepository();
  for (const id of [GRANT, OTHER_GRANT]) {
    await grants.save(
      AgentGrant.create({
        id,
        userId: USER,
        agentClientId: CLIENT,
        scopes: ['files:read'],
        pathPatterns: [],
        allowRequestsFromEditors: false,
        expiresAt: new Date('2027-01-01T00:00:00Z'),
        lastUsedAt: NOW,
        state: 'ACTIVE',
        pauseReason: null,
        pausedAt: null,
        revokedReason: null,
        quotas: { editsPerDay: 10, openSuggestionsPerProject: 10, suggestionsPerProposal: 10 },
        projects: [PROJECT, OTHER_PROJECT].map((projectId) => ({ projectId, removedAt: null, removedReason: null })),
      }),
    );
  }
  const streams = new InMemoryStreamRegistry();
  const closed: AgentRefusalReason[] = [];
  streams.tryRegister({ id: 's', grantId: GRANT, userId: USER, projectId: PROJECT, agentClientId: CLIENT, credentials: [], close: (reason) => closed.push(reason) }, 4);
  const world = agentWorkWorld({ streams, grants, clock });
  await world.openSession(GRANT, PROJECT, 1);
  await world.openSession(GRANT, OTHER_PROJECT, 2);
  await world.openSession(OTHER_GRANT, PROJECT, 3);
  return { ...world, clock, streams, closed };
}

const ids = (...seqs: number[]) => seqs.map((seq) => sessionId(seq));

describe('StopAgentWork', () => {
  it('closes the streams and the edit sessions the end of access is about, and nobody sees those agents there', async () => {
    const world = await setUp();
    await world.work.stop({ kind: 'grantInProject', grantId: GRANT, projectId: PROJECT }, 'grant_state');
    expect(world.closed).toEqual(['grant_state']);
    expect(await world.open()).toEqual({ shown: ids(2, 3), stored: ids(2, 3) });
  });

  it('closes everything everywhere when agents are turned off', async () => {
    const world = await setUp();
    for (let seq = 10; seq < 40; seq += 1) await world.openSession(GRANT, PROJECT, seq);
    await world.work.stop({ kind: 'all' }, 'instance_setting');
    expect(await world.open()).toEqual({ shown: [], stored: [] });
  });

  it('ends the access although the live side cannot be reached, and says so', async () => {
    const world = await setUp();
    const warnings: string[] = [];
    const work = new StopAgentWork({
      streams: world.streams,
      sessions: world.sessions,
      collaboration: world.live,
      clock: world.clock,
      logger: { warn: (message) => warnings.push(message) },
    });
    world.live.failNext('unavailable');
    world.live.failNext('unavailable');
    await work.stop({ kind: 'grant', grantId: GRANT }, 'grant_state');
    const { stored } = await world.open();
    expect(stored).toEqual(ids(3));
    expect(warnings).toHaveLength(1);
  });

  it('ends the access although the sessions cannot be read, and says so', async () => {
    const world = await setUp();
    const warnings: string[] = [];
    const sessions = { closeAll: () => Promise.reject(new Error('down')) };
    const logger = { warn: (message: string) => warnings.push(message) };
    const work = new StopAgentWork({ streams: world.streams, sessions, collaboration: world.live, clock: world.clock, logger });
    await work.stop({ kind: 'grant', grantId: GRANT }, 'grant_state');
    expect(world.closed).toEqual(['grant_state']);
    expect(warnings).toHaveLength(1);
  });
});
