import { ApplySuggestionsUseCase, DeadlineExceededError, UndoAcceptedChangesUseCase } from '../../../src';
import type { ApplySuggestionsRequest, ChangeAttribution, FollowingRange, LiveDocumentKey, LiveTextDocument, SuggestionApplication } from '../../../src';
import { InMemoryLiveDocumentGateway } from '../../ports/live/in-memory-live-document-gateway';
import { ALICE, DOCUMENT, liveWorld } from './live-world';

const ATTRIBUTION = { userId: ALICE.userId, grantId: null, agentName: null };

/** A live side that fails while it looks one anchor up. */
class FailingLookupGateway extends InMemoryLiveDocumentGateway {
  failing: FollowingRange | null = null;

  override async transact<T>(document: LiveDocumentKey, attribution: ChangeAttribution | null, work: (live: LiveTextDocument) => T): Promise<T> {
    const resolveIn = (live: LiveTextDocument) => (anchor: FollowingRange) => {
      if (anchor === this.failing) throw new Error('no such position');
      return live.resolve(anchor);
    };
    return super.transact(document, attribution, (live) => work({ ...live, resolve: resolveIn(live) }));
  }
}

function opened(text: string, gateway = new InMemoryLiveDocumentGateway()) {
  const world = { ...liveWorld(), gateway };
  world.gateway.seed(DOCUMENT, text);
  const anchor = (passage: string): Promise<FollowingRange> =>
    world.gateway.transact(DOCUMENT, null, (live) => {
      const from = live.text().indexOf(passage);
      return live.anchorFor({ from, to: from + passage.length });
    });
  const item = async (id: string | null, expected: string, replacement: string): Promise<SuggestionApplication> => ({
    id,
    anchor: await anchor(expected),
    expected,
    replacement,
  });
  const request = (items: readonly SuggestionApplication[], seconds = 10): ApplySuggestionsRequest => ({
    document: DOCUMENT,
    attribution: ATTRIBUTION,
    items,
    deadline: new Date(world.clock.now().getTime() + seconds * 1000),
  });
  return { world, item, request, apply: new ApplySuggestionsUseCase(world), undo: new UndoAcceptedChangesUseCase(world) };
}

describe('ApplySuggestionsUseCase', () => {
  it('applies every matching change as one change of the person who accepted', async () => {
    const { world, item, request, apply } = opened('one two three');
    const items = [await item('a', 'three', '3'), await item('b', 'one', 'uno')];
    const result = await apply.execute(request(items));
    expect(world.gateway.textOf(DOCUMENT)).toBe('uno two 3');
    expect(result).toMatchObject({
      success: true,
      value: { outcomes: [{ id: 'a', status: 'applied', replaced: 'three' }, { id: 'b', status: 'applied', replaced: 'one' }] },
    });
    expect(world.gateway.changes).toEqual([expect.objectContaining({ attribution: ATTRIBUTION, replaces: 2 })]);
  });

  it('leaves out, whole, a change whose text is no longer there, and applies the others', async () => {
    const { world, item, request, apply } = opened('one two three');
    const [first, second, third] = [await item('a', 'one', 'uno'), await item('b', 'three', '3'), await item('c', 'two', 'dos')];
    const items = [first, { ...second, expected: 'thre' }, { ...third, anchor: new Uint8Array([200]) }];
    const result = await apply.execute(request(items));
    expect(world.gateway.textOf(DOCUMENT)).toBe('uno two three');
    expect(result).toMatchObject({
      success: true,
      value: {
        outcomes: [
          { id: 'a', status: 'applied' },
          { id: 'b', status: 'changed', current: 'three' },
          { id: 'c', status: 'changed', current: null },
        ],
      },
    });
  });

  it('applies only the first of two changes to the same text', async () => {
    const { world, item, request, apply } = opened('one two');
    const items = [await item('a', 'one two', 'both'), await item('b', 'two', 'dos')];
    const result = await apply.execute(request(items));
    expect(world.gateway.textOf(DOCUMENT)).toBe('both');
    expect(result).toMatchObject({ success: true, value: { outcomes: [{ status: 'applied' }, { status: 'changed' }] } });
  });

  it('applies a replacement and insertions right behind it, in the order they are listed', async () => {
    const { world, item, request, apply, undo } = opened('one two');
    const behind = async (id: string, text: string): Promise<SuggestionApplication> => ({
      id,
      anchor: await world.gateway.transact(DOCUMENT, null, (live) => live.anchorFor({ from: 3, to: 3 })),
      expected: '',
      replacement: text,
    });
    const items = [await item('a', 'one', 'uno'), await behind('b', ', dos'), await behind('c', ', tres'), await item('d', ' two', '')];
    const accepted = await apply.execute(request(items));
    if (!accepted.success) throw new Error('not applied');
    expect(world.gateway.textOf(DOCUMENT)).toBe('uno, dos, tres');
    const changes = accepted.value.outcomes.map((outcome, index) => {
      if (outcome.status !== 'applied') throw new Error('not applied');
      return { id: null, anchor: outcome.range, expected: items[index].replacement, replacement: outcome.replaced };
    });
    expect(await undo.execute(request(changes))).toMatchObject({ success: true });
    expect(world.gateway.textOf(DOCUMENT)).toBe('one two');
  });

  it('puts passages deleted next to each other back in their order', async () => {
    const { world, item, request, apply, undo } = opened('one two three');
    const items = [await item('a', 'one ', ''), await item('b', 'two ', '')];
    const accepted = await apply.execute(request(items));
    if (!accepted.success) throw new Error('not applied');
    expect(world.gateway.textOf(DOCUMENT)).toBe('three');
    const changes = accepted.value.outcomes.map((outcome) => {
      if (outcome.status !== 'applied') throw new Error('not applied');
      return { id: null, anchor: outcome.range, expected: '', replacement: outcome.replaced };
    });
    await undo.execute(request(changes));
    expect(world.gateway.textOf(DOCUMENT)).toBe('one two three');
  });

  it('looks up every anchor before it changes any text, so a lookup that fails leaves the document whole', async () => {
    const gateway = new FailingLookupGateway();
    const { item, request, apply } = opened('one two', gateway);
    const [first, second] = [await item('a', 'one', 'uno'), await item('b', 'two', 'dos')];
    gateway.failing = second.anchor;
    await expect(apply.execute(request([first, second]))).rejects.toThrow('no such position');
    expect(gateway.textOf(DOCUMENT)).toBe('one two');
  });

  it('drops the work once its deadline has passed, also while the document was loading', async () => {
    const { world, item, request, apply } = opened('one');
    const items = [await item('a', 'one', 'uno')];
    expect(await apply.execute(request(items, -1))).toMatchObject({ success: false, error: expect.any(DeadlineExceededError) });
    world.gateway.beforeTransact = () => world.clock.advance(60_000);
    expect(await apply.execute(request(items))).toMatchObject({ success: false, error: expect.any(DeadlineExceededError) });
    expect(world.gateway.textOf(DOCUMENT)).toBe('one');
  });
});

describe('UndoAcceptedChangesUseCase', () => {
  it('restores what was replaced, except where someone changed the accepted text', async () => {
    const { world, item, request, apply, undo } = opened('one two three');
    const items = [await item('a', 'one', 'uno'), await item('b', 'three', 'tres'), await item('c', 'two', '')];
    const accepted = await apply.execute(request(items));
    if (!accepted.success) throw new Error('not applied');
    expect(world.gateway.textOf(DOCUMENT)).toBe('uno  tres');
    world.gateway.type(DOCUMENT, { from: 6, to: 7 }, 'R');

    const changes = accepted.value.outcomes.map((outcome, index) => {
      if (outcome.status !== 'applied') throw new Error('not applied');
      return { id: null, anchor: outcome.range, expected: items[index].replacement, replacement: outcome.replaced };
    });
    const result = await undo.execute(request(changes));
    expect(world.gateway.textOf(DOCUMENT)).toBe('one two tRes');
    expect(result).toMatchObject({
      success: true,
      value: { outcomes: [{ status: 'applied' }, { status: 'changed' }, { status: 'applied', replaced: '' }] },
    });
  });

  it('drops the work once its deadline has passed', async () => {
    const { item, request, undo } = opened('one');
    const late = request([await item(null, 'one', 'uno')], -1);
    expect(await undo.execute(late)).toMatchObject({ success: false, error: expect.any(DeadlineExceededError) });
  });
});
