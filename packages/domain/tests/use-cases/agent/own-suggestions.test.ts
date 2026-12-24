import { AgentGrantId, ProposalId, ReplaceSuggestionUseCase, ReviewCommentId, WithdrawSuggestionsUseCase } from '../../../src';
import type { FileNodeId, ProposedChange } from '../../../src';
import { AUDIT_AGENT_PROPOSED, AUDIT_AGENT_READ, AUDIT_AGENT_SUGGESTION_WITHDRAWN } from '../../../src/audit-actions';
import { decisionWorld } from '../review/decision-world';
import { GRANT, PROJECT, USER, uuid, type ReadWorldSetup } from './agent-read-world';

const REQUEST = { principal: { grantId: GRANT } };
const OTHER_GRANT = AgentGrantId.create(uuid(32));
const PROPOSAL = ProposalId.create(uuid(700));

async function setUp(setup: ReadWorldSetup = {}) {
  const world = await decisionWorld(setup);
  const file = await world.textFile(PROJECT, 'one.adoc', 'The old text.\n\nMore of it.', 500);
  return { ...world, file, withdraw: new WithdrawSuggestionsUseCase(world.review), replace: new ReplaceSuggestionUseCase(world.review) };
}

function correction(fileNodeId: FileNodeId, overrides: Partial<ProposedChange> = {}): ProposedChange {
  return {
    fileNodeId, anchor: { kind: 'lines', from: 1, to: 1 }, expected: 'The old text.', operation: 'REPLACE', text: 'The newest text.', rationale: null, ...overrides,
  };
}

describe('WithdrawSuggestionsUseCase', () => {
  it('takes back the agent’s own undecided suggestions and cannot tell another agent’s from a missing one', async () => {
    const world = await setUp();
    const open = await world.suggest(world.file, 'old', 'new', { proposalId: PROPOSAL });
    const outdated = await world.suggest(world.file, 'More', 'Less', { outcome: 'OUTDATED' });
    const foreign = await world.suggest(world.file, 'text', 'words', { grantId: OTHER_GRANT });
    const missing = ReviewCommentId.create(uuid(800));
    const result = await world.withdraw.execute(REQUEST, { projectId: PROJECT, ids: [open.id, outdated.id, foreign.id, missing] });
    expect(result).toEqual({ success: true, value: { withdrawn: [open.id, outdated.id], skipped: [foreign.id, missing] } });
    expect(await world.reviews.countOpenSuggestions(PROJECT, null)).toBe(1);
    expect(await world.audit.findAll()).toMatchObject([
      { userId: USER, action: AUDIT_AGENT_SUGGESTION_WITHDRAWN, resourceId: open.id.value, metadata: { via: 'agent', grantId: GRANT.value } },
      { action: AUDIT_AGENT_SUGGESTION_WITHDRAWN, resourceId: outdated.id.value },
    ]);
    expect(world.events.published.map(({ event }) => event.type)).toEqual(['review-items-changed', 'proposal-changed', 'agents-changed']);
  });

  it('is refused without the review scope', async () => {
    const world = await setUp();
    const suggestion = await world.suggest(world.file, 'old', 'new');
    const grant = await world.grants.findById(GRANT);
    if (grant === null) throw new Error('no grant');
    await world.grants.save(grant.revoke('USER', world.clock.now()));
    expect(await world.withdraw.execute(REQUEST, { projectId: PROJECT, ids: [suggestion.id] })).toMatchObject({ success: false });
    expect(await world.reviews.countOpenSuggestions(PROJECT, null)).toBe(1);
  });
});

describe('ReplaceSuggestionUseCase', () => {
  it('puts the corrected change in place of the outdated one, in the same proposal', async () => {
    const world = await setUp();
    const outdated = await world.suggest(world.file, 'old', 'new', { outcome: 'OUTDATED', proposalId: PROPOSAL });
    const result = await world.replace.execute(REQUEST, { projectId: PROJECT, suggestionId: outdated.id, change: correction(world.file) });
    if (!result.success) throw result.error;
    const [corrected] = result.value;
    expect(result.value).toHaveLength(1);
    expect(corrected).toMatchObject({ outcome: 'OPEN' });
    expect(corrected.suggestion).toMatchObject({ text: 'The newest text.', proposalId: PROPOSAL, grantId: GRANT });
    expect(await world.reviews.findSuggestions(PROJECT, [outdated.id])).toEqual([]);
    expect(await world.audit.findAll()).toMatchObject([
      { action: AUDIT_AGENT_PROPOSED, resourceId: corrected.id.value, metadata: { via: 'agent', replaces: outdated.id.value } },
    ]);
    expect(world.events.published.map(({ event }) => event)).toContainEqual({
      type: 'proposal-changed', proposalId: PROPOSAL.value, grantId: GRANT.value, suggestionIds: [outdated.id.value, corrected.id.value], reason: null,
    });
  });

  it('keeps the outdated suggestion when the correction does not fit either', async () => {
    const world = await setUp();
    const outdated = await world.suggest(world.file, 'old', 'new', { outcome: 'OUTDATED' });
    const change = correction(world.file, { expected: 'Something else.' });
    const result = await world.replace.execute(REQUEST, { projectId: PROJECT, suggestionId: outdated.id, change });
    expect(result).toMatchObject({ success: false, error: { changes: [{ index: 0, current: 'The old text.' }] } });
    expect(await world.reviews.findSuggestions(PROJECT, [outdated.id])).toHaveLength(1);
  });

  it.each([
    ['gives the text now there, as a recorded read, to an agent that may read files', ['review:write', 'files:read'] as const, 'The old text.', 1],
    ['gives no text to an agent that may not read files', ['review:write'] as const, null, 0],
  ])('%s', async (_case, scopes, current, reads) => {
    const world = await setUp({ grant: { scopes: [...scopes] } });
    const outdated = await world.suggest(world.file, 'old', 'new', { outcome: 'OUTDATED' });
    const change = correction(world.file, { expected: 'Something else.' });
    const result = await world.replace.execute(REQUEST, { projectId: PROJECT, suggestionId: outdated.id, change });
    expect(result).toMatchObject({ success: false, error: { changes: [{ index: 0, current }] } });
    const audits = await world.audit.findAll();
    expect(audits.filter(({ action }) => action === AUDIT_AGENT_READ)).toHaveLength(reads);
  });

  it('stops before anchoring anything when the correction has more regions than a proposal may', async () => {
    const world = await setUp({ grant: { quotas: { editsPerDay: 10, openSuggestionsPerProject: 10, suggestionsPerProposal: 1 } } });
    const outdated = await world.suggest(world.file, 'old', 'new', { outcome: 'OUTDATED' });
    const anchored = jest.spyOn(world.collaboration, 'anchorPlaces');
    const lines = Array.from({ length: 9 }, (_, index) => `line ${index}`);
    const file = await world.textFile(PROJECT, 'many.adoc', lines.join('\n'), 520);
    const change = correction(file, {
      anchor: { kind: 'lines', from: 1, to: 9 }, expected: lines.join('\n'), text: lines.map((line, index) => (index % 4 === 1 ? 'x' : line)).join('\n'),
    });
    const result = await world.replace.execute(REQUEST, { projectId: PROJECT, suggestionId: outdated.id, change });
    expect(result).toMatchObject({ success: false, error: { refusal: { reason: 'quota' } } });
    expect(anchored).not.toHaveBeenCalled();
  });

  it('keeps the outdated suggestion and pauses the agent when it has as many open suggestions as it may', async () => {
    const world = await setUp({ grant: { quotas: { editsPerDay: 10, openSuggestionsPerProject: 1, suggestionsPerProposal: 10 } } });
    await world.suggest(world.file, 'More', 'Less');
    const outdated = await world.suggest(world.file, 'old', 'new', { outcome: 'OUTDATED' });
    const result = await world.replace.execute(REQUEST, { projectId: PROJECT, suggestionId: outdated.id, change: correction(world.file) });
    expect(result).toMatchObject({ success: false, error: { refusal: { reason: 'quota' } } });
    expect(await world.grants.findById(GRANT)).toMatchObject({ state: 'PAUSED', pauseReason: 'QUOTA' });
    expect(await world.reviews.findSuggestions(PROJECT, [outdated.id])).toHaveLength(1);
    expect(await world.reviews.countOpenSuggestions(PROJECT, GRANT)).toBe(1);
  });

  it('is replaced once when two corrections of it arrive together', async () => {
    const world = await setUp();
    const outdated = await world.suggest(world.file, 'old', 'new', { outcome: 'OUTDATED' });
    const send = () => world.replace.execute(REQUEST, { projectId: PROJECT, suggestionId: outdated.id, change: correction(world.file) });
    const results = await Promise.all([send(), send()]);
    expect(results.filter(({ success }) => success)).toHaveLength(1);
    expect(results.find(({ success }) => !success)).toMatchObject({ error: { name: 'ReviewOperationInvalidError' } });
    expect(await world.reviews.countOpenSuggestions(PROJECT, GRANT)).toBe(1);
  });

  it('stores nothing when the agent loses its access while its correction is being anchored', async () => {
    const world = await setUp();
    const outdated = await world.suggest(world.file, 'old', 'new', { outcome: 'OUTDATED' });
    const grant = await world.grants.findById(GRANT);
    if (grant === null) throw new Error('no grant');
    world.collaboration.beforeAnchoring = () => void world.grants.save(grant.revoke('USER', world.clock.now()));
    const result = await world.replace.execute(REQUEST, { projectId: PROJECT, suggestionId: outdated.id, change: correction(world.file) });
    expect(result).toMatchObject({ success: false, error: { refusal: { reason: 'grant_state' } } });
    expect(await world.reviews.findSuggestions(PROJECT, [outdated.id])).toHaveLength(1);
    expect(await world.reviews.countOpenSuggestions(PROJECT, GRANT)).toBe(0);
  });

  it('refuses an open suggestion, and answers not found for another agent’s or a missing one', async () => {
    const world = await setUp();
    const open = await world.suggest(world.file, 'old', 'new');
    const foreign = await world.suggest(world.file, 'text', 'words', { grantId: OTHER_GRANT, outcome: 'OUTDATED' });
    const change = correction(world.file);
    const anchored = jest.spyOn(world.collaboration, 'anchorPlaces');
    const onOpen = await world.replace.execute(REQUEST, { projectId: PROJECT, suggestionId: open.id, change });
    expect(onOpen).toMatchObject({ success: false, error: { name: 'ReviewOperationInvalidError' } });
    expect(anchored).not.toHaveBeenCalled();
    for (const suggestionId of [foreign.id, ReviewCommentId.create(uuid(800))]) {
      const result = await world.replace.execute(REQUEST, { projectId: PROJECT, suggestionId, change });
      expect(result).toMatchObject({ success: false, error: { refusal: { reason: 'not_in_grant' } } });
    }
  });
});
