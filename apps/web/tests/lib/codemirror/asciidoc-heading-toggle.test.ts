import type { EditorState } from '@codemirror/state';
import { headingLevelAt, setHeadingLevel } from '@/lib/codemirror/asciidoc-heading-toggle';
import { asciidocState } from './helpers/asciidoc-test-language';

/** The document after choosing `level` with the cursor where `‸` is. */
function choose(source: string, level: number): string {
  const state: EditorState = asciidocState(source);
  return state.update(setHeadingLevel(state, level)).state.doc.toString();
}

describe('headingLevelAt', () => {
  test.each([
    ['= Document title‸', 1],
    ['== Sec‸tion', 2],
    ['=== Section', 3],
    ['==== Section', 4],
    ['===== Section', 5],
    ['====== Section', 6],
  ])('counts the markers of %s', (source, level) => {
    expect(headingLevelAt(asciidocState(source.includes('‸') ? source : `${source}‸`))).toBe(level);
  });

  test.each([
    ['plain text', 'Just te‸xt'],
    ['a marker with no title', '== ‸'],
    ['a heading-like line in a listing block', '----\n== Not‸ a heading\n----'],
    ['seven markers', '======= Too deep‸'],
  ])('is 0 on %s', (_case, source) => {
    expect(headingLevelAt(asciidocState(source))).toBe(0);
  });

  test('reads the line of the cursor, not its neighbours', () => {
    expect(headingLevelAt(asciidocState('== Title\n\nBody‸ text'))).toBe(0);
  });
});

describe('setHeadingLevel', () => {
  test('replaces a different level, keeping the title', () => {
    expect(choose('== Sec‸tion', 4)).toBe('==== Section');
    expect(choose('====== Six‸', 3)).toBe('=== Six');
  });

  test('removes the marker and its space when the same level is chosen again', () => {
    expect(choose('=== Sec‸tion\n\nBody', 3)).toBe('Section\n\nBody');
  });

  test('replaces or removes markers the grammar reads as paragraph text, rather than adding more', () => {
    expect(choose('Intro\n== Plain‸', 2)).toBe('Intro\nPlain');
    expect(choose('Intro\n== Plain‸', 3)).toBe('Intro\n=== Plain');
  });

  test('treats markers on the line after a closed listing block as markers', () => {
    expect(choose('----\ncode\n----\n== ‸', 2)).toBe('----\ncode\n----\n');
    expect(choose('----\ncode\n----\n== Title‸', 3)).toBe('----\ncode\n----\n=== Title');
  });

  test('prefixes a line that is not a heading, as the toolbar always has', () => {
    expect(choose('Plain‸ text', 2)).toBe('== Plain text');
  });

  test('treats markers with no title yet as that level: the same level removes them, another replaces them', () => {
    expect(choose('== ‸', 2)).toBe('');
    expect(choose('== ‸', 3)).toBe('=== ');
  });

  test('prefixes a heading-like line inside a listing block rather than replacing it', () => {
    expect(choose('----\n== Not‸ a heading\n----', 3)).toBe('----\n=== == Not a heading\n----');
  });

  test('changes only the main cursor line', () => {
    expect(choose('== One\n\n== Tw‸o', 3)).toBe('== One\n\n=== Two');
  });
});

describe('setHeadingLevel on a two-line title', () => {
  test('reads its level from the underline', () => {
    expect(headingLevelAt(asciidocState('Intro.\n\nTi‸tle\n-----\n\nText.'))).toBe(2);
    expect(headingLevelAt(asciidocState('Intro.\n\nTi‸tle\n~~~~~\n\nText.'))).toBe(3);
  });

  test('another level writes the markers and drops the underline', () => {
    expect(choose('Intro.\n\nTi‸tle\n-----\n\nText.', 3)).toBe('Intro.\n\n=== Title\n\nText.');
  });

  test('works from the underline as from the title', () => {
    expect(headingLevelAt(asciidocState('Intro.\n\nTitle\n--‸---\n\nText.'))).toBe(2);
    expect(choose('Intro.\n\nTitle\n--‸---\n\nText.', 3)).toBe('Intro.\n\n=== Title\n\nText.');
    expect(choose('Intro.\n\nTitle\n--‸---\n\nText.', 2)).toBe('Intro.\n\nTitle\n\nText.');
  });

  test('the same level drops the underline, leaving the text', () => {
    expect(choose('Intro.\n\nTi‸tle\n-----\n\nText.', 2)).toBe('Intro.\n\nTitle\n\nText.');
  });
});

describe('setHeadingLevel and the cursor', () => {
  it('puts the cursor after the marker it inserts on a blank line, so typing writes the title', () => {
    const state = asciidocState('= Doc\n\n‸');
    const next = state.update(setHeadingLevel(state, 2)).state;
    expect(next.doc.toString()).toBe('= Doc\n\n== ');
    expect(next.selection.main.head).toBe(next.doc.length);
  });

  it('keeps a cursor in the title at the same place in the title when the level changes', () => {
    const state = asciidocState('= Doc\n\n== Ti‸tle');
    const next = state.update(setHeadingLevel(state, 3)).state;
    expect(next.doc.toString()).toBe('= Doc\n\n=== Title');
    expect(next.doc.sliceString(next.selection.main.head - 2, next.selection.main.head + 3)).toBe('Title');
  });

  it('replaces markers that have no title yet instead of stacking a second set', () => {
    const state = asciidocState('= Doc\n\n== ‸');
    const next = state.update(setHeadingLevel(state, 3)).state;
    expect(next.doc.toString()).toBe('= Doc\n\n=== ');
    expect(next.selection.main.head).toBe(next.doc.length);
  });

  it('leaves an example block delimiter, which has no space after its marks, to be prefixed like any line', () => {
    expect(choose('= Doc\n\n‸====', 2)).toBe('= Doc\n\n== ====');
  });
});

describe('setHeadingLevel on a Markdown-style heading', () => {
  it.each([
    ['another level replaces its markers', 3, '=== Setup'],
    ['its own level removes them', 2, 'Setup'],
  ])('%s', (_label, level, title) => {
    expect(choose('= Doc\n\n## Se‸tup', level)).toBe(`= Doc\n\n${title}`);
  });
});

it('keeps the cursor on the heading when its underline goes', () => {
  const state = asciidocState('Setup it\n---‸-----\nBody.');
  const next = state.update(setHeadingLevel(state, 3)).state;
  expect(next.doc.toString()).toBe('=== Setup it\nBody.');
  expect(next.selection.main.head).toBe('=== Setup it'.length);
});

describe('setHeadingLevel on a title with the marker repeated after it', () => {
  it.each([
    ['## Se‸tup ##', 3, '=== Setup ==='],
    ['== Se‸tup ==', 2, 'Setup'],
    ['== In C‸# ==', 3, '=== In C# ==='],
    ['== a ‸=', 3, '=== a ='],
  ])('%j at level %d', (line, level, expected) => {
    expect(choose(`= Doc\n\n${line}`, level)).toBe(`= Doc\n\n${expected}`);
  });
});
