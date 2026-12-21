import { AnchorPlacesUseCase, CollaborativeDocumentUnavailableError, RecordRevisionUseCase } from '../../../src';
import type { ChangeAttribution, LiveDocumentKey, LiveTextDocument } from '../../../src';
import { ALICE, DOCUMENT, liveWorld } from './live-world';

/** A document of `text` read at a version, and a way to type into it as the server records it. */
async function opened(text: string) {
  const world = liveWorld();
  world.gateway.seed(DOCUMENT, text);
  const version = await world.journal.current(DOCUMENT, world.clock.now());
  const record = new RecordRevisionUseCase(world.journal, world.clock);
  const type = async (from: number, to: number, insert: string): Promise<void> => {
    world.clock.advance(10);
    const removed = world.gateway.textOf(DOCUMENT).slice(from, to);
    world.gateway.type(DOCUMENT, { from, to }, insert);
    await record.execute({ document: DOCUMENT, author: ALICE, edits: [{ from, to, insert, removed }] });
  };
  return { world, version: version.value, type, useCase: new AnchorPlacesUseCase(world) };
}

describe('AnchorPlacesUseCase', () => {
  it('makes an anchor that follows the text, also when others typed before it since it was read', async () => {
    const { world, version, type, useCase } = await opened('one two');
    await type(0, 0, 'zero ');
    const result = await useCase.execute({ document: DOCUMENT, baseVersion: version, places: [{ from: 4, to: 7, expected: 'two' }] });
    if (!result.success || result.value.kind !== 'evaluated' || result.value.places[0].status !== 'anchored') throw new Error('not anchored');
    const { anchor } = result.value.places[0];
    await type(0, 0, '>> ');
    const found = await world.gateway.transact(DOCUMENT, null, (live) => {
      const range = live.resolve(anchor);
      return range === null ? null : live.text().slice(range.from, range.to);
    });
    expect(found).toBe('two');
  });

  it('reports a place whose text changed, with what is there now', async () => {
    const { version, type, useCase } = await opened('one two');
    await type(4, 5, 'T');
    const result = await useCase.execute({
      document: DOCUMENT,
      baseVersion: version,
      places: [
        { from: 4, to: 7, expected: 'two' },
        { from: 0, to: 3, expected: 'ONE' },
        { from: 0, to: 3, expected: 'one' },
      ],
    });
    expect(result).toMatchObject({
      success: true,
      value: {
        kind: 'evaluated',
        places: [{ status: 'changed', current: 'Two' }, { status: 'changed', current: 'one' }, { status: 'anchored' }],
      },
    });
  });

  it('answers "too old" for a version the journal does not reach back to', async () => {
    const { version, useCase } = await opened('one');
    const result = await useCase.execute({ document: DOCUMENT, baseVersion: version - 1, places: [] });
    expect(result).toEqual({ success: true, value: { kind: 'too_old', version } });
  });

  it('starts over when someone types meanwhile, and gives up when they never pause', async () => {
    const once = await opened('one two');
    let typed = false;
    once.world.gateway.beforeTransact = () => {
      if (typed) return;
      typed = true;
      void once.type(0, 3, 'uno!');
    };
    const places = [{ from: 4, to: 7, expected: 'two' }];
    const result = await once.useCase.execute({ document: DOCUMENT, baseVersion: once.version, places });
    expect(result).toMatchObject({ success: true, value: { places: [{ status: 'anchored' }] } });

    const always = await opened('one two');
    always.world.gateway.beforeTransact = () => void always.type(0, 0, 'x');
    const refused = await always.useCase.execute({ document: DOCUMENT, baseVersion: always.version, places });
    expect(refused).toMatchObject({ success: false, error: expect.any(CollaborativeDocumentUnavailableError) });
  });

  it('reads the live text once, however many places are asked for', async () => {
    const { world, version } = await opened('word '.repeat(100));
    let reads = 0;
    const { gateway } = world;
    const counting = {
      exclusive: gateway.exclusive.bind(gateway),
      isLoaded: gateway.isLoaded.bind(gateway),
      transact: <T>(document: LiveDocumentKey, attribution: ChangeAttribution | null, work: (live: LiveTextDocument) => T): Promise<T> =>
        gateway.transact(document, attribution, (live) =>
          work({
            text: () => {
              reads += 1;
              return live.text();
            },
            resolve: (anchor) => live.resolve(anchor),
            anchorFor: (range) => live.anchorFor(range),
            replace: (range, insert) => live.replace(range, insert),
          }),
        ),
      people: (document: LiveDocumentKey) => world.gateway.people(document),
    };
    const places = Array.from({ length: 100 }, (_, index) => ({ from: index * 5, to: index * 5 + 4, expected: 'word' }));
    const result = await new AnchorPlacesUseCase({ ...world, gateway: counting }).execute({ document: DOCUMENT, baseVersion: version, places });
    expect(result).toMatchObject({ success: true, value: { kind: 'evaluated' } });
    expect(reads).toBe(1);
  });

  it('changes nothing', async () => {
    const { world, version, useCase } = await opened('one');
    await useCase.execute({ document: DOCUMENT, baseVersion: version, places: [{ from: 0, to: 3, expected: 'one' }] });
    expect(world.gateway.changes).toEqual([]);
    expect(world.gateway.textOf(DOCUMENT)).toBe('one');
  });
});
