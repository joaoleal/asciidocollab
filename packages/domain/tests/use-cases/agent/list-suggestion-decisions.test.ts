import { AgentGrantId, AuditLog, AuditLogId, ListSuggestionDecisionsUseCase, RejectSuggestionsUseCase } from '../../../src';
import type { ProjectId } from '../../../src';
import { makeSuggestion } from '../review/suggestion-factory';
import { EDITOR, peopleWorld, type PeopleWorld } from '../review/people-world';
import { GRANT, NOW, OTHER_PROJECT, PROJECT, USER, uuid } from './agent-read-world';

const REQUEST = { principal: { grantId: GRANT } };
const OTHER_GRANT = AgentGrantId.create(uuid(990));

/** Records a decision as the person's action does. */
async function decided(
  world: PeopleWorld,
  seq: number,
  action: string,
  { grantId = GRANT, projectId = PROJECT, ...facts }: { grantId?: AgentGrantId | null; projectId?: ProjectId; reason?: string } = {},
): Promise<void> {
  const metadata = grantId === null ? facts : { ...facts, grantId: grantId.value };
  const at = new Date(NOW.getTime() + seq * 1000);
  await world.audit.save(new AuditLog(AuditLogId.create(uuid(2000 + seq)), EDITOR, projectId, action, 'ReviewItem', uuid(3000 + seq), at, metadata));
}

async function list(world: PeopleWorld, limit = 50) {
  const result = await new ListSuggestionDecisionsUseCase(world.review).execute(REQUEST, { projectId: PROJECT, limit });
  if (!result.success) throw result.error;
  return result.value;
}

describe('ListSuggestionDecisionsUseCase', () => {
  it("tells the agent why a person rejected its suggestion, marked as a person's words", async () => {
    const world = await peopleWorld();
    const suggestion = makeSuggestion({ projectId: PROJECT, documentId: world.document, exact: 'Hello', text: 'Hi', authorId: USER, grantId: GRANT, at: NOW });
    await world.reviews.create(suggestion);
    const { reviews, members, grants, events, audit: auditLog } = world;
    const rejecting = new RejectSuggestionsUseCase({ reviews, members, grants, clients: { findById: async () => null }, events, auditLog });
    const rejected = await rejecting.execute({
      actorId: EDITOR, projectId: PROJECT, items: [{ id: suggestion.id, updatedAt: suggestion.updatedAt }], reason: 'It depends on the project.',
    });
    if (!rejected.success) throw rejected.error;

    expect(await list(world)).toEqual([
      { id: suggestion.id.value, decision: 'rejected', reason: { untrusted: true, text: 'It depends on the project.' }, decidedAt: expect.any(Date) },
    ]);
  });

  it('lists the newest first, up to the number asked for, and nothing but decisions', async () => {
    const world = await peopleWorld();
    await decided(world, 1, 'agent.suggestion_rejected');
    await decided(world, 2, 'agent.suggestion_accepted');
    await decided(world, 3, 'agent.suggestion_accepted');
    await decided(world, 4, 'agent.suggestion_withdrawn');

    const all = await list(world);
    const two = await list(world, 2);

    expect(all.map(({ id, decision, reason }) => [id, decision, reason])).toEqual([
      [uuid(3003), 'accepted', null],
      [uuid(3002), 'accepted', null],
      [uuid(3001), 'rejected', null],
    ]);
    expect(two.map(({ id }) => id)).toEqual([uuid(3003), uuid(3002)]);
  });

  it("leaves out other agents' suggestions, people's own, and other projects", async () => {
    const world = await peopleWorld();
    await decided(world, 1, 'agent.suggestion_rejected', { grantId: OTHER_GRANT, reason: 'Not for you' });
    await decided(world, 2, 'agent.suggestion_rejected', { grantId: null });
    await decided(world, 3, 'agent.suggestion_rejected', { projectId: OTHER_PROJECT });

    expect(await list(world)).toEqual([]);
  });

  it('refuses a grant without the review scope and records a read otherwise', async () => {
    const refused = await peopleWorld({ grant: { scopes: ['projects:read'] } });
    const result = await new ListSuggestionDecisionsUseCase(refused.review).execute(REQUEST, { projectId: PROJECT, limit: 5 });
    expect(!result.success && result.error.refusal.reason).toBe('scope');

    const world = await peopleWorld();
    await list(world);
    expect(await world.audit.findAll()).toMatchObject([{ action: 'agent.read', metadata: { operation: 'suggestion-decisions' } }]);
  });
});
