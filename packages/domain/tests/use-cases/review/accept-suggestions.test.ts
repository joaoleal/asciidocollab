import { AcceptSuggestionsUseCase, GitOperationInProgressError, PermissionDeniedError, ProposalId, ReviewComment, ReviewCommentId } from '../../../src';
import { AUDIT_AGENT_SUGGESTION_ACCEPTED, AUDIT_AGENT_SUGGESTION_OUTDATED } from '../../../src/audit-actions';
import { GRANT, PROJECT, USER, uuid } from '../agent/agent-read-world';
import { asSeen, decisionWorld, EDITOR, VIEWER } from './decision-world';

async function setUp() {
  const world = await decisionWorld();
  const one = await world.textFile(PROJECT, 'one.adoc', 'The old text. Another line.', 500);
  const two = await world.textFile(PROJECT, 'two.adoc', 'Some notes.', 510);
  return { ...world, one, two, useCase: new AcceptSuggestionsUseCase(world.decide) };
}

type World = Awaited<ReturnType<typeof setUp>>;

/** Stores a comment or task on the first file, which suggestions answer. */
async function answered(world: World, kind: 'task' | 'comment'): Promise<ReviewComment> {
  const document = await world.documents.findByFileNodeId(world.one);
  const item = new ReviewComment(ReviewCommentId.create(uuid(800)), PROJECT, document?.id ?? null, null, kind, 'Fix this', EDITOR, kind === 'task' ? 'open' : null);
  await world.reviews.create(item);
  return item;
}

async function statusOf(world: World, item: ReviewComment) {
  const stored = await world.reviews.findById(PROJECT, item.id);
  return stored?.isResolved() === true && stored.isTask() === false ? 'resolved' : stored?.status;
}

describe('AcceptSuggestionsUseCase', () => {
  it('puts the changes into every document at once, deletes the suggestions and says how to undo them', async () => {
    const world = await setUp();
    const first = await world.suggest(world.one, 'old', 'new');
    const second = await world.suggest(world.one, 'Another', 'One more');
    const third = await world.suggest(world.two, 'Some ', '', { operation: 'DELETE', text: null });
    const result = await world.useCase.execute({ actorId: EDITOR, projectId: PROJECT, items: asSeen(first, second, third) });

    if (!result.success) throw result.error;
    expect(await world.text(world.one)).toBe('The new text. One more line.');
    expect(await world.text(world.two)).toBe('notes.');
    expect(result.value).toMatchObject({ outdated: [], skipped: [] });
    expect(result.value.accepted.map(({ id, fileNodeId, text, replaced }) => [id.value, fileNodeId.value, text, replaced])).toEqual([
      [first.id.value, world.one.value, 'new', 'old'],
      [second.id.value, world.one.value, 'One more', 'Another'],
      [third.id.value, world.two.value, '', 'Some '],
    ]);
    expect(await world.reviews.findSuggestions(PROJECT, [first.id, second.id, third.id])).toEqual([]);
  });

  it('makes the person the author of the change, with the proposal and the agent on record', async () => {
    const world = await setUp();
    const proposalId = ProposalId.create(uuid(700));
    const suggestion = await world.suggest(world.one, 'old', 'new', { proposalId, requestedById: VIEWER });
    await world.useCase.execute({ actorId: EDITOR, projectId: PROJECT, items: asSeen(suggestion) });

    expect(await world.audit.findAll()).toMatchObject([
      {
        userId: EDITOR,
        action: AUDIT_AGENT_SUGGESTION_ACCEPTED,
        resourceId: suggestion.id.value,
        metadata: { proposalId: proposalId.value, grantId: GRANT.value, agentName: 'Writer', requestedById: VIEWER.value },
      },
    ]);
    const document = await world.documents.findByFileNodeId(world.one);
    if (document === null) throw new Error('no document');
    expect(world.events.published.map(({ event }) => event)).toEqual([
      { type: 'review-items-changed', documentId: document.id.value },
      { type: 'proposal-changed', proposalId: proposalId.value, grantId: GRANT.value, suggestionIds: [suggestion.id.value], reason: null },
    ]);
  });

  it('marks a suggestion whose text was edited outdated, says what is there now and applies the others', async () => {
    const world = await setUp();
    const edited = await world.suggest(world.one, 'old', 'new');
    const fine = await world.suggest(world.one, 'Another', 'One more');
    const document = await world.documents.findByFileNodeId(world.one);
    if (document === null) throw new Error('no document');
    world.collaboration.type({ projectId: PROJECT, yjsStateId: document.yjsStateId }, { kind: 'user', userId: USER, grantId: null }, [{ from: 4, to: 7, insert: 'odd' }]);

    const result = await world.useCase.execute({ actorId: EDITOR, projectId: PROJECT, items: asSeen(edited, fine) });
    if (!result.success) throw result.error;
    expect(result.value.accepted.map(({ id }) => id.value)).toEqual([fine.id.value]);
    expect(result.value.outdated).toEqual([{ id: edited.id, current: 'odd' }]);
    expect(await world.text(world.one)).toBe('The odd text. One more line.');
    const [kept] = await world.reviews.findSuggestions(PROJECT, [edited.id]);
    expect(kept.outcome).toBe('OUTDATED');
    const entries = await world.audit.findAll();
    expect(entries.map(({ action, resourceId }) => [action, resourceId])).toEqual([
      [AUDIT_AGENT_SUGGESTION_ACCEPTED, fine.id.value],
      [AUDIT_AGENT_SUGGESTION_OUTDATED, edited.id.value],
    ]);
  });

  it('splits a very large accept, so that no request to the live side is too big for it', async () => {
    const world = await setUp();
    const large = '"'.repeat(200_000);
    const words = Array.from({ length: 12 }, (_, index) => `<${String(index).padStart(2, '0')}>`);
    const file = await world.textFile(PROJECT, 'large.adoc', words.join(' '), 530);
    const suggestions = [];
    for (const word of words) suggestions.push(await world.suggest(file, word, large));
    const sizes: number[] = [];
    const useCase = new AcceptSuggestionsUseCase({
      ...world.decide,
      collaboration: {
        applySuggestions: async (request) => {
          sizes.push(Buffer.byteLength(JSON.stringify(request.items.map(({ expected, replacement }) => ({ expected, replacement })))));
          return {
            success: true,
            value: {
              version: 1,
              outcomes: request.items.map(({ id, anchor, expected }) => ({ id, status: 'applied' as const, range: anchor, replaced: expected })),
            },
          };
        },
      },
    });
    const result = await useCase.execute({ actorId: EDITOR, projectId: PROJECT, items: asSeen(...suggestions) });
    expect(result.success && result.value.accepted).toHaveLength(12);
    expect(sizes.length).toBeGreaterThan(1);
    expect(Math.max(...sizes)).toBeLessThan(4 * 1024 * 1024);
  });

  it('acts only on the version the person saw, and names what it left alone', async () => {
    const world = await setUp();
    const suggestion = await world.suggest(world.one, 'old', 'new');
    const outdated = await world.suggest(world.one, 'Another', 'One', { outcome: 'OUTDATED' });
    const missing = ReviewCommentId.create(uuid(800));
    const result = await world.useCase.execute({
      actorId: EDITOR,
      projectId: PROJECT,
      items: [{ id: suggestion.id, updatedAt: new Date(0) }, ...asSeen(outdated), { id: missing, updatedAt: suggestion.updatedAt }],
    });
    expect(result).toMatchObject({ success: true, value: { accepted: [], outdated: [] } });
    expect(result.success && result.value.skipped).toEqual([
      { id: suggestion.id, reason: 'changed' },
      { id: outdated.id, reason: 'changed' },
      { id: missing, reason: 'missing' },
    ]);
    expect(await world.text(world.one)).toBe('The old text. Another line.');
  });

  it('leaves the suggestions open when the live side could not be reached, so that they can be accepted later', async () => {
    const world = await setUp();
    const suggestion = await world.suggest(world.one, 'old', 'new');
    const other = await world.suggest(world.two, 'Some', 'My');
    world.collaboration.failNext('unavailable');
    const result = await world.useCase.execute({ actorId: EDITOR, projectId: PROJECT, items: asSeen(suggestion, other) });
    if (!result.success) throw result.error;
    expect(result.value.accepted.map(({ id }) => id.value)).toEqual([other.id.value]);
    expect(result.value.outdated).toEqual([]);
    expect(result.value.skipped).toEqual([{ id: suggestion.id, reason: 'unavailable' }]);
    const entries = await world.audit.findAll();
    expect(entries.map(({ action }) => action)).toEqual([AUDIT_AGENT_SUGGESTION_ACCEPTED]);

    const kept = await world.reviews.findSuggestions(PROJECT, [suggestion.id]);
    const again = await world.useCase.execute({ actorId: EDITOR, projectId: PROJECT, items: asSeen(...kept) });
    if (!again.success) throw again.error;
    expect(again.value.accepted.map(({ id }) => id.value)).toEqual([suggestion.id.value]);
  });

  it.each(['outcome_unknown', 'outcome_unknown_after_apply'] as const)(
    'never tries again when the live side ends with %s: the suggestion becomes outdated',
    async (failure) => {
      const world = await setUp();
      const suggestion = await world.suggest(world.one, 'old', 'new');
      const other = await world.suggest(world.two, 'Some', 'My');
      world.collaboration.failNext(failure);
      const result = await world.useCase.execute({ actorId: EDITOR, projectId: PROJECT, items: asSeen(suggestion, other) });
      if (!result.success) throw result.error;
      expect(result.value.outdated).toEqual([{ id: suggestion.id, current: null }]);
      expect(result.value.accepted.map(({ id }) => id.value)).toEqual([other.id.value]);
      const [kept] = await world.reviews.findSuggestions(PROJECT, [suggestion.id]);
      expect(kept.outcome).toBe('OUTDATED');
    },
  );

  it('lets one of two people who accept the same suggestion at once apply it', async () => {
    const world = await setUp();
    const suggestion = await world.suggest(world.one, 'old', 'new');
    const items = asSeen(suggestion);
    const results = await Promise.all([EDITOR, USER].map((actorId) => world.useCase.execute({ actorId, projectId: PROJECT, items })));
    expect(results.map((result) => (result.success ? result.value.accepted.length : -1)).toSorted()).toEqual([0, 1]);
    expect(await world.text(world.one)).toBe('The new text. Another line.');
  });

  it('works on after the agent lost its access and the project turned agents off', async () => {
    const world = await setUp();
    const suggestion = await world.suggest(world.one, 'old', 'new');
    const grant = await world.grants.findById(GRANT);
    if (grant === null) throw new Error('no grant');
    await world.grants.save(grant.revoke('USER', world.clock.now()));
    const result = await world.useCase.execute({ actorId: EDITOR, projectId: PROJECT, items: asSeen(suggestion) });
    expect(result.success && result.value.accepted).toHaveLength(1);
  });

  it('refuses viewers, and everyone while git changes the files', async () => {
    const world = await setUp();
    const items = asSeen(await world.suggest(world.one, 'old', 'new'));
    const viewer = await world.useCase.execute({ actorId: VIEWER, projectId: PROJECT, items });
    expect(viewer.success ? null : viewer.error).toBeInstanceOf(PermissionDeniedError);
    await world.gitOperations.begin({ projectId: PROJECT, kind: 'PULL', triggeredByUserId: USER });
    const during = await world.useCase.execute({ actorId: EDITOR, projectId: PROJECT, items });
    expect(during.success ? null : during.error).toBeInstanceOf(GitOperationInProgressError);
    expect(await world.reviews.countOpenSuggestions(PROJECT, null)).toBe(1);
  });

  it('leaves a suggestion alone whose file was deleted', async () => {
    const world = await setUp();
    const suggestion = await world.suggest(world.one, 'old', 'new');
    if (suggestion.documentId === null) throw new Error('no document');
    world.reviews.loseDocument(suggestion.documentId);
    const result = await world.useCase.execute({ actorId: EDITOR, projectId: PROJECT, items: asSeen(suggestion) });
    expect(result.success && result.value.skipped).toEqual([{ id: suggestion.id, reason: 'changed' }]);
  });

  describe('answering a task or comment', () => {
    it('closes the task once no open suggestion answers it, in the name of the person who accepted', async () => {
      const world = await setUp();
      const task = await answered(world, 'task');
      const first = await world.suggest(world.one, 'old', 'new', { answersThreadId: task.id });
      const second = await world.suggest(world.two, 'Some', 'Few', { answersThreadId: task.id });

      await world.useCase.execute({ actorId: EDITOR, projectId: PROJECT, items: asSeen(first) });
      expect(await statusOf(world, task)).toBe('open');

      await world.useCase.execute({ actorId: EDITOR, projectId: PROJECT, items: asSeen(second) });
      const closed = await world.reviews.findById(PROJECT, task.id);
      expect([closed?.status, closed?.resolvedById?.value]).toEqual(['resolved', EDITOR.value]);
      const audits = await world.audit.findAll();
      expect(audits.find(({ action }) => action === 'review.status_changed')).toMatchObject({
        userId: EDITOR,
        resourceId: task.id.value,
        metadata: { status: 'resolved', closedBy: 'accepted_suggestion' },
      });
    });

    it('resolves a comment the same way', async () => {
      const world = await setUp();
      const comment = await answered(world, 'comment');
      const suggestion = await world.suggest(world.one, 'old', 'new', { answersThreadId: comment.id });
      await world.useCase.execute({ actorId: EDITOR, projectId: PROJECT, items: asSeen(suggestion) });
      expect(await statusOf(world, comment)).toBe('resolved');
      const audits = await world.audit.findAll();
      expect(audits.map(({ action }) => action)).toContain('review.resolved');
    });

    it('leaves it open when the suggestion could not be applied', async () => {
      const world = await setUp();
      const task = await answered(world, 'task');
      const suggestion = await world.suggest(world.one, 'old', 'new', { answersThreadId: task.id });
      const document = await world.documents.findByFileNodeId(world.one);
      if (document === null) throw new Error('no document');
      world.collaboration.seed({ projectId: PROJECT, yjsStateId: document.yjsStateId }, 'Something else entirely.');
      await world.useCase.execute({ actorId: EDITOR, projectId: PROJECT, items: asSeen(suggestion) });
      expect(await statusOf(world, task)).toBe('open');
    });

    it("keeps a closed task as its closer left it", async () => {
      const world = await setUp();
      const task = await answered(world, 'task');
      task.setStatus('wontfix', USER);
      await world.reviews.update(task);
      const suggestion = await world.suggest(world.one, 'old', 'new', { answersThreadId: task.id });
      await world.useCase.execute({ actorId: EDITOR, projectId: PROJECT, items: asSeen(suggestion) });
      expect(await statusOf(world, task)).toBe('wontfix');
    });
  });
});
