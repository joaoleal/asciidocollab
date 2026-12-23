import { ProjectAgentPolicy, ReviewComment, ReviewCommentId } from '../../../src';
import type { AgentRequestAuthor, UserId } from '../../../src';
import { DEFAULTS, GRANT, NOW, PROJECT, USER, uuid } from '../agent/agent-read-world';
import { EDITOR, VIEWER, peopleWorld, type PeopleWorld } from './people-world';

const person = (userId: UserId, displayName: string): AgentRequestAuthor => ({ userId, displayName, kind: 'person' });

async function ask(world: PeopleWorld, author: AgentRequestAuthor) {
  const comment = await world.thread(800);
  return world.decide.execute({ grantId: GRANT, comment, author });
}

const requestEvents = (world: PeopleWorld) => world.events.published.filter(({ event }) => event.type === 'agent-request');

describe('DecideAgentRequest', () => {
  it("asks the agent when its own user addresses it, naming the thread, who asked and the text", async () => {
    const world = await peopleWorld();

    const request = await ask(world, person(USER, 'Ana'));

    expect(request).toMatchObject({ delivered: true, notDeliveredReason: null, requestedById: USER, createdAt: NOW });
    expect(requestEvents(world)).toEqual([
      {
        projectId: PROJECT.value,
        event: {
          type: 'agent-request',
          requestId: request.id.value,
          grantId: GRANT.value,
          threadId: uuid(800),
          from: { displayName: 'Ana', kind: 'person' },
          text: 'Please tighten this',
        },
      },
    ]);
    expect(await world.requests.findLastDelivered(ReviewCommentId.create(uuid(800)), GRANT)).toMatchObject({ requestedById: USER });
  });

  it('asks the agent for another editor only when the grant allows it', async () => {
    const closed = await peopleWorld();
    const open = await peopleWorld({ grant: { allowRequestsFromEditors: true } });

    expect(await ask(closed, person(EDITOR, 'Rui'))).toMatchObject({ delivered: false, notDeliveredReason: 'NOT_ALLOWED', requestedById: EDITOR });
    expect(requestEvents(closed)).toEqual([]);
    expect(await ask(open, person(EDITOR, 'Rui'))).toMatchObject({ delivered: true, requestedById: EDITOR });
    expect(requestEvents(open)).toHaveLength(1);
  });

  it('never asks for someone who may not edit', async () => {
    const world = await peopleWorld({ grant: { allowRequestsFromEditors: true } });
    expect(await ask(world, person(VIEWER, 'Vera'))).toMatchObject({ delivered: false, notDeliveredReason: 'NOT_ALLOWED' });
  });

  it("never asks for an agent, even one of the same user", async () => {
    const world = await peopleWorld({ grant: { allowRequestsFromEditors: true } });
    const request = await ask(world, { userId: USER, displayName: 'Spellbot', kind: 'agent' });
    expect(request).toMatchObject({ delivered: false, notDeliveredReason: 'FROM_AGENT', requestedById: USER });
    expect(requestEvents(world)).toEqual([]);
  });

  it.each([
    ['the grant is paused', { grant: { state: 'PAUSED', pauseReason: 'USER', pausedAt: new Date(0) } }],
    ['the grant may not read reviews', { grant: { scopes: ['projects:read'] } }],
    ['the file is outside the paths of the grant', { grant: { pathPatterns: ['reference/**'] } }],
  ])('does not ask when %s', async (_case, setup) => {
    const world = await peopleWorld(setup);
    expect(await ask(world, person(USER, 'Ana'))).toMatchObject({ delivered: false, notDeliveredReason: 'GRANT_INACTIVE' });
    expect(requestEvents(world)).toEqual([]);
  });

  it('does not ask once the grant has expired', async () => {
    const world = await peopleWorld();
    world.clock.advance(60 * 86_400_000);
    expect(await ask(world, person(USER, 'Ana'))).toMatchObject({ notDeliveredReason: 'GRANT_INACTIVE' });
  });

  it('does not ask while the project allows no agents', async () => {
    const world = await peopleWorld();
    await world.policies.save(
      ProjectAgentPolicy.defaultFor(PROJECT, DEFAULTS).change({ mode: 'DISABLED' }, { gitConnected: false, by: USER, at: NOW }),
    );
    expect(await ask(world, person(USER, 'Ana'))).toMatchObject({ notDeliveredReason: 'GRANT_INACTIVE' });
  });

  it('names the thread, not the reply that carries the request, and records it on the reply', async () => {
    const world = await peopleWorld();
    const root = await world.thread(800);
    const reply = new ReviewComment(ReviewCommentId.create(uuid(801)), PROJECT, world.document, root.id, 'comment', 'And this?', USER);
    await world.reviews.create(reply);

    const request = await world.decide.execute({ grantId: GRANT, comment: reply, author: person(USER, 'Ana') });

    expect(request.commentId).toBe(reply.id);
    expect(requestEvents(world)[0].event).toMatchObject({ threadId: root.id.value, text: 'And this?' });
  });

  it('audits who asked and whether the agent was told, and records no refusal of the agent', async () => {
    const world = await peopleWorld();
    const request = await ask(world, person(EDITOR, 'Rui'));

    const audits = await world.audit.findByProjectId(PROJECT);
    expect(audits.map(({ action }) => action)).toEqual(['agent.requested']);
    expect(audits[0]).toMatchObject({
      userId: EDITOR,
      resourceType: 'AgentRequest',
      resourceId: request.id.value,
      metadata: expect.objectContaining({ grantId: GRANT.value, threadId: uuid(800), delivered: false, reason: 'NOT_ALLOWED' }),
    });
  });
});
