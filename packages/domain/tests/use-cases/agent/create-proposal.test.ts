import { AgentRequest, AgentRequestId, AnchorsChangedError, CreateProposalUseCase, FileNodeId, MAX_PLACES_TO_FOLLOW, ReviewCommentId, ReviewAnchor, ReviewComment, Role, UserId } from '../../../src';
import type { CreateProposalInput, ProposedChange } from '../../../src';
import { AUDIT_AGENT_PROPOSED, AUDIT_AGENT_READ } from '../../../src/audit-actions';
import { DEFAULTS, GRANT, NOW, OTHER_PROJECT, PROJECT, USER, uuid } from './agent-read-world';
import { reviewWorld, type ReviewWorld } from './agent-review-world';

const REQUEST = { principal: { grantId: GRANT } };
const CHAPTER = '= Book\n\n== One\n\nThe old text.\n\nMore of it.\n\nThe last line.';

async function chapterWorld(setup: Parameters<typeof reviewWorld>[0] = {}): Promise<ReviewWorld & { file: FileNodeId; notes: FileNodeId }> {
  const world = await reviewWorld(setup);
  const file = await world.textFile(PROJECT, 'chapters/one.adoc', CHAPTER, 500);
  const notes = await world.textFile(PROJECT, 'notes.adoc', 'Some notes.\n', 510);
  return { ...world, file, notes };
}

function change(fileNodeId: FileNodeId, overrides: Partial<ProposedChange> = {}): ProposedChange {
  return {
    fileNodeId,
    anchor: { kind: 'lines', from: 5, to: 5 },
    expected: 'The old text.',
    operation: 'REPLACE',
    text: 'The new text.',
    rationale: null,
    ...overrides,
  };
}

function proposal(changes: ProposedChange[], overrides: Partial<CreateProposalInput> = {}): CreateProposalInput {
  return { projectId: PROJECT, title: 'Clearer wording', rationale: 'It read badly.', answersThreadId: null, changes, ...overrides };
}

async function storedSuggestions(world: ReviewWorld) {
  const keys = await world.reviews.listSuggestionKeys(PROJECT, {});
  return world.reviews.findSuggestions(PROJECT, keys.map(({ id }) => id));
}

/** Three changes in two files that fit nowhere. */
const misses = (world: { file: FileNodeId; notes: FileNodeId }) => [
  change(world.file, { expected: 'x' }),
  change(world.file, { anchor: { kind: 'lines', from: 7, to: 7 }, expected: 'y' }),
  change(world.notes, { anchor: { kind: 'lines', from: 1, to: 1 }, expected: 'z' }),
];

/** Proposes them and tells what text comes back for each. */
const currents = async (world: ReviewWorld & { file: FileNodeId; notes: FileNodeId }) => {
  const result = await new CreateProposalUseCase(world.review).execute(REQUEST, proposal(misses(world)));
  if (result.success || !(result.error instanceof AnchorsChangedError)) throw new Error('expected the changed anchors');
  return result.error.changes.map(({ current }) => current);
};

describe('CreateProposalUseCase', () => {
  it('stores the proposal with its suggestions, anchored where they belong and attributed to the agent’s user', async () => {
    const world = await chapterWorld();
    const result = await new CreateProposalUseCase(world.review).execute(REQUEST, proposal([change(world.file), change(world.notes, {
      anchor: { kind: 'lines', from: 1, to: 1 }, expected: 'Some notes.', operation: 'DELETE', text: null, rationale: 'Not needed.',
    })]));

    if (!result.success) throw result.error;
    const [first, second] = result.value.suggestions;
    expect(first).toMatchObject({ kind: 'suggestion', outcome: 'OPEN', body: '', authorId: USER });
    expect(first.suggestion).toMatchObject({ operation: 'REPLACE', text: 'The new text.', grantId: GRANT, proposalId: result.value.proposal.id });
    expect(first.anchor?.quote).toMatchObject({ exact: 'The old text.' });
    expect(first.anchor).toMatchObject({ lineHint: 5, sectionId: '_one' });
    expect(second.suggestion).toMatchObject({ operation: 'DELETE', text: null });
    expect(second.body).toBe('Not needed.');
    expect(await storedSuggestions(world)).toHaveLength(2);
    expect(await world.proposals.findByIds(PROJECT, [result.value.proposal.id])).toHaveLength(1);
  });

  it('makes one suggestion of each separate region a replacement touches', async () => {
    const world = await chapterWorld();
    const result = await new CreateProposalUseCase(world.review).execute(REQUEST, proposal([change(world.file, {
      anchor: { kind: 'lines', from: 5, to: 9 },
      expected: 'The old text.\n\nMore of it.\n\nThe last line.',
      text: 'The new text.\n\nMore of it.\n\nThe very last line.',
    })]));

    if (!result.success) throw result.error;
    expect(result.value.suggestions.map((item) => [item.anchor?.quote?.exact, item.suggestion?.text])).toEqual([
      ['The old text.', 'The new text.'],
      ['The last line.', 'The very last line.'],
    ]);
  });

  it('puts an insertion behind the passage it names', async () => {
    const world = await chapterWorld();
    const result = await new CreateProposalUseCase(world.review).execute(REQUEST, proposal([change(world.file, { operation: 'INSERT', text: ' And more.' })]));
    if (!result.success) throw result.error;
    expect(result.value.suggestions[0].suggestion).toMatchObject({ operation: 'INSERT', text: ' And more.' });
    expect(result.value.suggestions[0].anchor?.quote).toMatchObject({ exact: '', prefix: expect.stringMatching(/The old text\.$/) });
  });

  it('stores nothing and names every change whose text is another by now', async () => {
    const world = await chapterWorld();
    const result = await new CreateProposalUseCase(world.review).execute(REQUEST, proposal([
      change(world.file),
      change(world.file, { anchor: { kind: 'lines', from: 7, to: 7 }, expected: 'Something else.' }),
      change(world.notes, { anchor: { kind: 'lines', from: 40, to: 41 }, expected: 'Gone.' }),
    ]));
    expect(result.success).toBe(false);
    const error = result.success ? null : result.error;
    if (!(error instanceof AnchorsChangedError)) throw new Error('expected the changed anchors');
    expect(error.changes).toEqual([{ index: 1, current: 'More of it.' }, { index: 2, current: null }]);
    expect(await storedSuggestions(world)).toEqual([]);
    expect(world.events.published).toEqual([]);
  });

  describe('when a change no longer fits', () => {
    it('records the text it gives back as a read of each file', async () => {
      const world = await chapterWorld();
      expect(await currents(world)).toEqual(['The old text.', 'More of it.', 'Some notes.']);
      expect(await world.audit.findAll()).toMatchObject([
        { userId: USER, action: AUDIT_AGENT_READ, metadata: { operation: 'conflict', path: 'chapters/one.adoc' } },
        { userId: USER, action: AUDIT_AGENT_READ, metadata: { operation: 'conflict', path: 'notes.adoc' } },
      ]);
    });

    it('gives no text to an agent that may not read files', async () => {
      const world = await chapterWorld({ grant: { scopes: ['projects:read', 'review:write'] } });
      expect(await currents(world)).toEqual([null, null, null]);
      expect(await world.audit.findAll()).toEqual([]);
    });

    it('gives back no more text than one read may return', async () => {
      const world = await chapterWorld();
      const review = { ...world.review, settings: { defaults: async () => ({ ...DEFAULTS, readMaxBytes: 24 }) } };
      const result = await new CreateProposalUseCase(review).execute(REQUEST, proposal(misses(world)));
      expect(result).toMatchObject({ success: false, error: { changes: [{ current: 'The old text.' }, { current: 'More of it.' }, { current: null }] } });
      expect(await world.audit.findAll()).toHaveLength(1);
    });
  });

  it('audits, tells the agent’s user and the project, and shows the agent at work', async () => {
    const world = await chapterWorld();
    const result = await new CreateProposalUseCase(world.review).execute(REQUEST, proposal([change(world.file)]));
    if (!result.success) throw result.error;
    const { proposal: stored, suggestions } = result.value;
    expect(await world.audit.findAll()).toMatchObject([
      {
        action: AUDIT_AGENT_PROPOSED,
        resourceId: stored.id.value,
        metadata: { via: 'agent', grantId: GRANT.value, agentName: 'Writer', suggestionIds: [suggestions[0].id.value] },
      },
    ]);
    expect(world.notifications.all()).toMatchObject([
      { kind: 'PROPOSAL_WAITING', userId: USER, subjectId: stored.id.value, text: 'Writer proposed 1 suggestion in Book.' },
    ]);
    const types = world.events.published.map(({ event }) => event.type);
    expect(types).toEqual(['review-items-changed', 'proposal-changed', 'agents-changed']);
    expect(world.events.published[1].event).toEqual({
      type: 'proposal-changed', proposalId: stored.id.value, grantId: GRANT.value, suggestionIds: [suggestions[0].id.value], reason: null,
    });
    expect(world.collaboration.touches).toEqual([{ grantId: GRANT.value, fileNodeId: world.file.value }]);
  });

  it.each([
    ['a file that does not exist', () => FileNodeId.create(uuid(900))],
    ['a binary file', (world: ReviewWorld) => world.binaryFile(PROJECT, 'cover.png', Buffer.from('x'), 520)],
    ['a file of another project', (world: ReviewWorld) => world.textFile(OTHER_PROJECT, 'other.adoc', 'The old text.', 530)],
  ])('answers not found for %s', async (_case, target) => {
    const world = await chapterWorld();
    const result = await new CreateProposalUseCase(world.review).execute(REQUEST, proposal([change(world.file), change(await target(world))]));
    expect(result).toMatchObject({ success: false, error: { refusal: { reason: 'not_in_grant' } } });
    expect(await storedSuggestions(world)).toEqual([]);
  });

  it('refuses a file outside the paths the grant covers, whatever the other files are', async () => {
    const world = await chapterWorld({ grant: { pathPatterns: ['chapters/**'] } });
    const result = await new CreateProposalUseCase(world.review).execute(REQUEST, proposal([change(world.file), change(world.notes)]));
    expect(result.success).toBe(false);
    expect(await storedSuggestions(world)).toEqual([]);
  });

  it('answers a comment only when its file is one the agent may see', async () => {
    const world = await chapterWorld({ grant: { pathPatterns: ['chapters/**'] } });
    const threadIn = async (documentSeq: number, id: number) => {
      const document = await world.documents.findByFileNodeId(FileNodeId.create(uuid(documentSeq)));
      if (document === null) throw new Error('no document');
      const thread = new ReviewComment(ReviewCommentId.create(uuid(id)), PROJECT, document.id, null, 'comment', 'Please fix.', USER, null, null, null, null, null,
        new ReviewAnchor(null, { prefix: '', exact: 'old', suffix: '' }, 5, null));
      await world.reviews.create(thread);
      return thread.id;
    };
    const seen = await threadIn(500, 601);
    const hidden = await threadIn(510, 602);
    const useCase = new CreateProposalUseCase(world.review);

    const answered = await useCase.execute(REQUEST, proposal([change(world.file)], { answersThreadId: seen }));
    if (!answered.success) throw answered.error;
    expect(answered.value.suggestions[0].suggestion?.answersThreadId?.value).toBe(seen.value);
    expect(await useCase.execute(REQUEST, proposal([change(world.file)], { answersThreadId: hidden }))).toMatchObject({ success: false });
    const missing = await useCase.execute(REQUEST, proposal([change(world.file)], { answersThreadId: ReviewCommentId.create(uuid(603)) }));
    expect(missing).toMatchObject({ success: false, error: { refusal: { reason: 'not_in_grant' } } });
  });

  it.each<[string, Partial<ProposedChange>, Partial<CreateProposalInput>]>([
    ['a replacement without text', { text: null }, {}],
    ['a deletion with text', { operation: 'DELETE' }, {}],
    ['a change that changes nothing', { text: 'The old text.' }, {}],
    ['a text over 256 KiB', { text: 'é'.repeat(131_073) }, {}],
    ['an empty title', {}, { title: '  ' }],
    ['no changes', {}, { changes: [] }],
  ])('refuses %s', async (_case, overrides, input) => {
    const world = await chapterWorld();
    const result = await new CreateProposalUseCase(world.review).execute(REQUEST, proposal([change(world.file, overrides)], input));
    expect(result).toMatchObject({ success: false, error: { name: 'ValidationError' } });
    expect(await storedSuggestions(world)).toEqual([]);
  });

  it('pauses the grant when a proposal has more suggestions than it may, counted after splitting', async () => {
    const world = await chapterWorld({ grant: { quotas: { editsPerDay: 10, openSuggestionsPerProject: 10, suggestionsPerProposal: 1 } } });
    const result = await new CreateProposalUseCase(world.review).execute(REQUEST, proposal([change(world.file, {
      anchor: { kind: 'lines', from: 5, to: 9 },
      expected: 'The old text.\n\nMore of it.\n\nThe last line.',
      text: 'The new text.\n\nMore of it.\n\nThe very last line.',
    })]));
    expect(result).toMatchObject({ success: false, error: { refusal: { reason: 'quota' } } });
    expect(await world.grants.findById(GRANT)).toMatchObject({ state: 'PAUSED', pauseReason: 'QUOTA' });
    expect(world.notifications.all()).toMatchObject([{ kind: 'AGENT_PAUSED_QUOTA' }]);
    expect(await storedSuggestions(world)).toEqual([]);
  });

  it('asks the live side for nothing, and reads no further file, once a proposal has more regions than it may', async () => {
    const world = await chapterWorld({ grant: { quotas: { editsPerDay: 10, openSuggestionsPerProject: 10, suggestionsPerProposal: 3 } } });
    const lines = Array.from({ length: 40 }, (_, index) => `line ${index}`);
    const many = await world.textFile(PROJECT, 'many.adoc', lines.join('\n'), 540);
    const read = jest.spyOn(world.collaboration, 'readVersioned');
    const anchored = jest.spyOn(world.collaboration, 'anchorPlaces');
    const result = await new CreateProposalUseCase(world.review).execute(REQUEST, proposal([
      change(many, {
        anchor: { kind: 'lines', from: 1, to: 40 },
        expected: lines.join('\n'),
        text: lines.map((line, index) => (index % 2 === 0 ? line : `${line}!`)).join('\n'),
      }),
      change(world.file),
    ]));
    expect(result).toMatchObject({ success: false, error: { refusal: { reason: 'quota' } } });
    expect(read).toHaveBeenCalledTimes(1);
    expect(anchored).not.toHaveBeenCalled();
  });

  it('asks for the anchors of a long proposal in requests the live side accepts', async () => {
    const world = await chapterWorld({ grant: { quotas: { editsPerDay: 10, openSuggestionsPerProject: 5000, suggestionsPerProposal: 5000 } } });
    const lines = Array.from({ length: MAX_PLACES_TO_FOLLOW + 1 }, (_, index) => `line ${index}`);
    const many = await world.textFile(PROJECT, 'chapters/many.adoc', lines.join('\n'), 540);
    const anchored = jest.spyOn(world.collaboration, 'anchorPlaces');
    const changes = lines.map((line, index) =>
      change(many, { anchor: { kind: 'lines', from: index + 1, to: index + 1 }, expected: line, operation: 'INSERT', text: '!' }),
    );
    const result = await new CreateProposalUseCase(world.review).execute(REQUEST, proposal(changes));
    if (!result.success) throw result.error;
    expect(result.value.suggestions).toHaveLength(MAX_PLACES_TO_FOLLOW + 1);
    expect(anchored.mock.calls.map(([request]) => request.places.length)).toEqual([MAX_PLACES_TO_FOLLOW, 1]);
  });

  it.each<[string, Partial<ProposedChange>]>([
    ['share a line', { anchor: { kind: 'lines', from: 5, to: 7 }, expected: 'The old text.\n\nMore of it.', text: 'Other.' }],
    ['are the same', {}],
    ['put text inside another one', { anchor: { kind: 'occurrence', text: 'The old', n: 1 }, expected: 'The old', operation: 'INSERT', text: 'est' }],
  ])('refuses two changes of one file that %s', async (_case, other) => {
    const world = await chapterWorld();
    const anchored = jest.spyOn(world.collaboration, 'anchorPlaces');
    const result = await new CreateProposalUseCase(world.review).execute(REQUEST, proposal([change(world.file), change(world.file, other)]));
    expect(result).toMatchObject({ success: false, error: { name: 'ValidationError' } });
    expect(anchored).not.toHaveBeenCalled();
    expect(await storedSuggestions(world)).toEqual([]);
  });

  it('accepts changes of one file right next to each other, and an insertion behind a replaced passage', async () => {
    const world = await chapterWorld();
    const result = await new CreateProposalUseCase(world.review).execute(REQUEST, proposal([
      change(world.file, { operation: 'INSERT', text: ' And more.' }),
      change(world.file),
      change(world.file, { anchor: { kind: 'lines', from: 6, to: 6 }, expected: '', text: 'In between.' }),
    ]));
    expect(result).toMatchObject({ success: true });
  });

  it('pauses the grant when it would have too many open suggestions in the project', async () => {
    const world = await chapterWorld({ grant: { quotas: { editsPerDay: 10, openSuggestionsPerProject: 1, suggestionsPerProposal: 10 } } });
    const useCase = new CreateProposalUseCase(world.review);
    expect(await useCase.execute(REQUEST, proposal([change(world.file)]))).toMatchObject({ success: true });
    const second = await useCase.execute(REQUEST, proposal([change(world.file)]));
    expect(second).toMatchObject({ success: false, error: { refusal: { reason: 'quota' } } });
    expect(await storedSuggestions(world)).toHaveLength(1);
    expect(await world.grants.findById(GRANT)).toMatchObject({ state: 'PAUSED' });
  });

  it('stores nothing when the agent loses its access while its text is checked', async () => {
    const world = await chapterWorld();
    world.collaboration.beforeAnchoring = () => {
      void world.members.updateRole(PROJECT, USER, Role.create('viewer'));
    };
    const result = await new CreateProposalUseCase(world.review).execute(REQUEST, proposal([change(world.file)]));
    expect(result.success).toBe(false);
    expect(await storedSuggestions(world)).toEqual([]);
  });

  it('lets an agent propose where only suggestions are allowed, never where agents are off', async () => {
    const policy = { allowDirectEdits: false, allowNewFiles: false, allowGitCommits: false, allowPushRequests: false, deleteMove: 'NEVER' } as const;
    const suggestOnly = await chapterWorld({ policy: { ...policy, mode: 'SUGGEST_ONLY' } });
    expect(await new CreateProposalUseCase(suggestOnly.review).execute(REQUEST, proposal([change(suggestOnly.file)]))).toMatchObject({ success: true });
    const disabled = await chapterWorld({ policy: { ...policy, mode: 'DISABLED' } });
    expect(await new CreateProposalUseCase(disabled.review).execute(REQUEST, proposal([change(disabled.file)]))).toMatchObject({ success: false });
  });

  it('names the member whose request it answers, on the proposal, its suggestions and the audit', async () => {
    const world = await chapterWorld();
    const document = await world.documents.findByFileNodeId(world.file);
    const thread = new ReviewComment(ReviewCommentId.create(uuid(800)), PROJECT, document?.id ?? null, null, 'task', 'Fix this', USER, 'open');
    await world.reviews.create(thread);
    const asked = (seq: number, requestedById: UserId, delivered: boolean) =>
      world.requests.save(
        AgentRequest.create({
          id: AgentRequestId.create(uuid(seq)),
          commentId: thread.id,
          grantId: GRANT,
          requestedById,
          delivered,
          notDeliveredReason: delivered ? null : 'NOT_ALLOWED',
          createdAt: new Date(NOW.getTime() + seq),
        }),
        'Fix this',
      );
    const editor = UserId.create(uuid(601));
    await asked(810, USER, true);
    await asked(811, editor, true);
    await asked(812, UserId.create(uuid(602)), false);

    const result = await new CreateProposalUseCase(world.review).execute(REQUEST, proposal([change(world.file)], { answersThreadId: thread.id }));

    if (!result.success) throw result.error;
    expect(result.value.proposal.requestedById).toEqual(editor);
    expect(result.value.suggestions[0].suggestion?.requestedById).toEqual(editor);
    const audits = await world.audit.findAll();
    expect(audits.find(({ action }) => action === AUDIT_AGENT_PROPOSED)?.metadata).toMatchObject({ requestedById: editor.value });
  });
});
