import { ReviewComment, ReviewCommentId, SweepSuggestionsUseCase } from '../../../src';
import { AUDIT_AGENT_SUGGESTION_OUTDATED } from '../../../src/audit-actions';
import { GRANT, NOW, PROJECT, USER, uuid } from '../agent/agent-read-world';
import { decisionWorld } from '../review/decision-world';

const DAY_MS = 86_400_000;

async function setUp() {
  const world = await decisionWorld();
  const file = await world.textFile(PROJECT, 'one.adoc', 'The old text.', 500);
  return { ...world, file, useCase: new SweepSuggestionsUseCase(world.decide) };
}

describe('SweepSuggestionsUseCase', () => {
  it('outdates an accept that never finished, but not one that may still be running', async () => {
    const world = await setUp();
    const suggestion = await world.suggest(world.file, 'old', 'new', { outcome: 'ACCEPTING' });
    world.clock.set(new Date(NOW.getTime() + 60_000));
    expect(await world.useCase.execute()).toEqual({ outdated: 0, removedComments: 0 });
    world.clock.set(new Date(NOW.getTime() + 65_001));
    expect(await world.useCase.execute()).toEqual({ outdated: 1, removedComments: 0 });
    const [swept] = await world.reviews.findSuggestions(PROJECT, [suggestion.id]);
    expect(swept.outcome).toBe('OUTDATED');
  });

  it('outdates open suggestions untouched for thirty days, records it and tells the readers; outdated ones stay', async () => {
    const world = await setUp();
    const suggestion = await world.suggest(world.file, 'old', 'new');
    world.clock.set(new Date(NOW.getTime() + 30 * DAY_MS - 1));
    expect(await world.useCase.execute()).toMatchObject({ outdated: 0 });
    world.clock.set(new Date(NOW.getTime() + 30 * DAY_MS));
    expect(await world.useCase.execute()).toMatchObject({ outdated: 1 });
    expect(await world.audit.findAll()).toMatchObject([
      { userId: null, action: AUDIT_AGENT_SUGGESTION_OUTDATED, resourceId: suggestion.id.value, metadata: { grantId: GRANT.value } },
    ]);
    expect(world.events.published).toMatchObject([{ projectId: PROJECT.value, event: { type: 'review-items-changed' } }]);
    world.clock.set(new Date(NOW.getTime() + 400 * DAY_MS));
    expect(await world.useCase.execute()).toMatchObject({ outdated: 0 });
    expect(await world.reviews.findSuggestions(PROJECT, [suggestion.id])).toHaveLength(1);
  });

  it('removes comments whose file was deleted', async () => {
    const world = await setUp();
    const document = await world.documents.findByFileNodeId(world.file);
    if (document === null) throw new Error('no document');
    await world.reviews.create(new ReviewComment(ReviewCommentId.create(uuid(801)), PROJECT, document.id, null, 'comment', 'Hm.', USER));
    world.reviews.loseDocument(document.id);
    expect(await world.useCase.execute()).toEqual({ outdated: 0, removedComments: 1 });
  });
});
