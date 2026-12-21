import { AgentGrantId, UserId } from '../../src';
import { CHANGED_PLACES_MAX, CHANGED_PLACES_WORK_MAX, changedPlaces, linesChanged } from '../../src/text/changed-places';
import type { TextEdit } from '../../src/text/carry-over';
import type { RevisionAuthor } from '../../src/ports/storage/collaborative-document-service';

const ANNA: RevisionAuthor = { kind: 'user', userId: UserId.create('550e8400-e29b-41d4-a716-446655440001'), grantId: null };
const BOB: RevisionAuthor = { kind: 'user', userId: UserId.create('550e8400-e29b-41d4-a716-446655440002'), grantId: null };
const AGENT: RevisionAuthor = { kind: 'agent', userId: ANNA.userId, grantId: AgentGrantId.create('550e8400-e29b-41d4-a716-446655440003') };
const at = (minute: number): Date => new Date(Date.UTC(2026, 11, 10, 10, minute));
const everyone = (): boolean => true;
const revision = (author: RevisionAuthor, minute: number, ...edits: TextEdit[]) => ({ author, at: at(minute), edits });

/** Edits that count how often they are looked at. */
function counted() {
  const looks = { count: 0 };
  const edit = (from: number, insert: string): TextEdit => ({
    get from() {
      looks.count += 1;
      return from;
    },
    to: from,
    insert,
  });
  return { looks, edit };
}
const spread = (edit: (from: number, insert: string) => TextEdit, start: number) =>
  Array.from({ length: CHANGED_PLACES_MAX }, (_, index) => edit(start + index * 10, 'x'));
const byPeople = ({ kind }: RevisionAuthor): boolean => kind === 'user';

describe('changedPlaces', () => {
  it('finds where each change is after the later ones', () => {
    // 'abcdef' → 'abXYcdef' → 'Zabxycdef' …
    const places = changedPlaces([revision(ANNA, 1, { from: 2, to: 2, insert: 'XY' }), revision(BOB, 2, { from: 0, to: 0, insert: 'Z' })], everyone);
    expect(places).toEqual([
      { author: BOB, at: at(2), range: { from: 0, to: 1 } },
      { author: ANNA, at: at(1), range: { from: 3, to: 5 } },
    ]);
  });

  it('keeps the edits of one revision apart, each in the text after all of them', () => {
    const places = changedPlaces([revision(ANNA, 1, { from: 0, to: 3, insert: 'x' }, { from: 10, to: 10, insert: 'yy' })], everyone);
    expect(places?.map(({ range }) => range)).toEqual([{ from: 0, to: 1 }, { from: 8, to: 10 }]);
  });

  it('joins what one author wrote in one place, with the time of the latest', () => {
    const places = changedPlaces([revision(ANNA, 1, { from: 5, to: 5, insert: 'ab' }), revision(ANNA, 3, { from: 7, to: 7, insert: 'c' })], everyone);
    expect(places).toEqual([{ author: ANNA, at: at(3), range: { from: 5, to: 8 } }]);
  });

  it('joins no two authors, and tells an agent from the person it acts for', () => {
    const places = changedPlaces([revision(ANNA, 1, { from: 5, to: 5, insert: 'ab' }), revision(AGENT, 2, { from: 7, to: 7, insert: 'c' })], everyone);
    expect(places?.map(({ author }) => author)).toEqual([ANNA, AGENT]);
  });

  it('points at the place where text was removed', () => {
    expect(changedPlaces([revision(ANNA, 1, { from: 4, to: 9, insert: '' })], everyone)).toEqual([{ author: ANNA, at: at(1), range: { from: 4, to: 4 } }]);
  });

  it('leaves out who is not asked about and still counts their changes in the places of others', () => {
    const places = changedPlaces([revision(ANNA, 1, { from: 5, to: 5, insert: 'x' }), revision(AGENT, 2, { from: 0, to: 0, insert: '12345' })], ({ kind }) => kind === 'user');
    expect(places).toEqual([{ author: ANNA, at: at(1), range: { from: 10, to: 11 } }]);
  });

  it('gives up on more places than anyone would read', () => {
    const edits = Array.from({ length: CHANGED_PLACES_MAX + 1 }, (_, index) => ({ from: index * 10, to: index * 10, insert: 'x' }));
    expect(changedPlaces([revision(ANNA, 1, ...edits)], everyone)).toBeNull();
    expect(changedPlaces([revision(ANNA, 1, ...edits.slice(1))], everyone)).toHaveLength(CHANGED_PLACES_MAX);
  });

  describe('the work it does', () => {
    it('does not grow with the places times the edits', () => {
      const { looks, edit } = counted();
      const places = changedPlaces([revision(ANNA, 1, ...spread(edit, 0)), revision(AGENT, 2, ...spread(edit, 5))], byPeople);
      expect(places).toHaveLength(CHANGED_PLACES_MAX);
      expect(looks.count).toBeLessThan(50 * CHANGED_PLACES_MAX);
    });

    it('stops before a revision that would take more than it may do', () => {
      const { looks, edit } = counted();
      const first = revision(ANNA, 1, ...spread(edit, 0));
      const later = Math.floor(CHANGED_PLACES_WORK_MAX / CHANGED_PLACES_MAX);
      const revisions = Array.from({ length: later - 2 }, () => revision(AGENT, 2, { from: 0, to: 0, insert: 'x' }));
      expect(changedPlaces([first, ...revisions], byPeople)).toHaveLength(CHANGED_PLACES_MAX);
      looks.count = 0;
      expect(changedPlaces([first, ...revisions, revision(AGENT, 3, edit(1, 'x')), revision(AGENT, 3, edit(1, 'x')), revision(AGENT, 3, edit(1, 'x'))], byPeople)).toBeNull();
      const whole = looks.count;
      looks.count = 0;
      expect(changedPlaces([first, ...revisions, ...Array.from({ length: 5000 }, () => revision(AGENT, 3, edit(1, 'x')))], byPeople)).toBeNull();
      expect(looks.count).toBeLessThanOrEqual(whole);
    });

    it('allows any number of changes in one place', () => {
      const typing = Array.from({ length: 20_000 }, (_, index) => revision(ANNA, 1, { from: index, to: index, insert: 'x' }));
      expect(changedPlaces(typing, everyone)).toEqual([{ author: ANNA, at: at(1), range: { from: 0, to: 20_000 } }]);
    });
  });
});

describe('linesChanged', () => {
  const text = 'one\ntwo\nthree\n';
  it.each([
    ['part of a line', { from: 5, to: 6 }, { from: 2, to: 2 }],
    ['a whole line with its break', { from: 4, to: 8 }, { from: 2, to: 2 }],
    ['the end of one line and the start of the next', { from: 6, to: 9 }, { from: 2, to: 3 }],
    ['a place where text was removed', { from: 8, to: 8 }, { from: 3, to: 3 }],
    ['only a line break', { from: 3, to: 4 }, { from: 1, to: 1 }],
    ['the empty last line', { from: 14, to: 14 }, { from: 4, to: 4 }],
  ])('names %s', (_name, range, lines) => {
    expect(linesChanged(text, [range])).toEqual([lines]);
  });
});
