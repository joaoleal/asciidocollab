import { ProposalId, RejectSuggestionsUseCase, ReviewCommentId } from '../../../src';
import { AUDIT_AGENT_SUGGESTION_REJECTED } from '../../../src/audit-actions';
import { GRANT, PROJECT, uuid } from '../agent/agent-read-world';
import { asSeen, decisionWorld, EDITOR, VIEWER } from './decision-world';

const PROPOSAL = ProposalId.create(uuid(700));

async function setUp() {
  const world = await decisionWorld();
  const file = await world.textFile(PROJECT, 'one.adoc', 'The old text.', 500);
  const suggestion = await world.suggest(file, 'old', 'new', { proposalId: PROPOSAL });
  return { ...world, file, suggestion, useCase: new RejectSuggestionsUseCase(world.decide) };
}

describe('RejectSuggestionsUseCase', () => {
  it('deletes the suggestion, records it and gives the agent the reason', async () => {
    const { useCase, suggestion, reviews, events, audit, text, file } = await setUp();
    const result = await useCase.execute({ actorId: EDITOR, projectId: PROJECT, items: asSeen(suggestion), reason: ' Too short. ' });
    expect(result).toEqual({ success: true, value: { rejected: [suggestion.id], skipped: [] } });
    expect(await reviews.findSuggestions(PROJECT, [suggestion.id])).toEqual([]);
    expect(await text(file)).toBe('The old text.');
    expect(events.published.map(({ event }) => event)).toContainEqual({
      type: 'proposal-changed', proposalId: PROPOSAL.value, grantId: GRANT.value, suggestionIds: [suggestion.id.value], reason: 'Too short.',
    });
    expect(await audit.findAll()).toMatchObject([
      { userId: EDITOR, action: AUDIT_AGENT_SUGGESTION_REJECTED, metadata: { reason: 'Too short.', proposalId: PROPOSAL.value, agentName: 'Writer' } },
    ]);
  });

  it('rejects outdated suggestions too, and leaves alone what changed or is gone', async () => {
    const { useCase, suggest, suggestion, file } = await setUp();
    const outdated = await suggest(file, 'text', 'words', { outcome: 'OUTDATED' });
    const accepting = await suggest(file, 'The', 'A', { outcome: 'ACCEPTING' });
    const missing = ReviewCommentId.create(uuid(800));
    const result = await useCase.execute({
      actorId: EDITOR,
      projectId: PROJECT,
      reason: null,
      items: [...asSeen(outdated, accepting), { id: suggestion.id, updatedAt: new Date(0) }, { id: missing, updatedAt: new Date(0) }],
    });
    expect(result).toEqual({
      success: true,
      value: {
        rejected: [outdated.id],
        skipped: [{ id: accepting.id, reason: 'changed' }, { id: suggestion.id, reason: 'changed' }, { id: missing, reason: 'missing' }],
      },
    });
  });

  it('refuses viewers and a reason over 1000 characters', async () => {
    const { useCase, suggestion, reviews } = await setUp();
    const items = asSeen(suggestion);
    expect(await useCase.execute({ actorId: VIEWER, projectId: PROJECT, items, reason: null })).toMatchObject({ success: false, error: { name: 'PermissionDeniedError' } });
    expect(await useCase.execute({ actorId: EDITOR, projectId: PROJECT, items, reason: 'x'.repeat(1001) })).toMatchObject({ success: false, error: { name: 'ValidationError' } });
    expect(await reviews.countOpenSuggestions(PROJECT, null)).toBe(1);
  });
});
