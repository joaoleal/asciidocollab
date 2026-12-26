import { revisionAttributes } from '../../src/reader/author-and-revision';
import {
  anchorAtEndOf,
  attributeListOf,
  blockAnchorOf,
  blockMacroOf,
  blockTitleOf,
  directiveOf,
  entryOf,
  fenceOf,
  isAnyItem,
  isAttributeLine,
  isBreak,
  itemOf,
  siblingItem,
  titleOf,
} from '../../src/reader/line-grammar';

const WORD = String.raw`\p{Alphabetic}\p{N}\p{Pc}`;
const ID = String.raw`[\p{Alphabetic}_:][${WORD}\-:.]*`;

/** The patterns of Asciidoctor 4.0.8 (`rx.js`), which the functions must answer like. */
const TITLE = /^(=={0,5}|##{0,5})[ \t]+(.+?)(?:[ \t]+\1)?$/;
const UNDERLINED = /^((?!\.).*?[\p{Alphabetic}\p{N}].*)$/u;
const TITLE_ANCHOR = new RegExp(String.raw` (\\)?\[\[(${ID})(?:, *(.+?))?\]\]$`, 'u');
const ANY_LIST = /^(?:[ \t]*(?:-|\*\**|\.\.*|\u2022|\d+\.|[a-zA-Z]\.|[IVXivx]+\))[ \t]|(?!\/\/[^/])[ \t]*[^ \t].*?(?::::{0,2}|;;)(?:$|[ \t])|<(?:\d+|\.)>[ \t])/;
const TERM = /^(?!\/\/[^/])[ \t]*([^ \t].*?)(:::{0,2}|;;)(?:$|[ \t]+([\s\S]*)$)/;
const siblingTerm = (mark: string) => new RegExp(String.raw`^(?!\/\/[^/])[ \t]*([^ \t].*?[^:]|[^ \t:])(${mark})(?:$|[ \t]+([\s\S]*)$)`);
const SIBLING_TERMS: Readonly<Record<string, RegExp>> = {
  '::': siblingTerm('::'),
  ':::': siblingTerm(':::'),
  '::::': siblingTerm('::::'),
  ';;': /^(?!\/\/[^/])[ \t]*([^ \t].*?)(;;)(?:$|[ \t]+([\s\S]*)$)/,
};
const BREAK = /^(?:'{3,}|<{3,}|([-*_])( *)\1\2\1)$/;
const INDENTED_BREAK = /^ {0,3}([-*_])( *)\1\2\1$/;
const ENTRY = new RegExp(String.raw`^:(!?[${WORD}][^:]*):(?:[ \t]+(.*))?$`, 'u');
const ANCHOR = new RegExp(String.raw`^\[\[(?:|(${ID})(?:, *(.+))?)\]\]$`, 'u');
const ATTRIBUTE_LIST = new RegExp(String.raw`^\[(|[${WORD}.#%{,"'].*)\]$`, 'u');
const ATTRIBUTE_LINE = new RegExp(String.raw`^\[(?:|[${WORD}.#%{,"'].*|\[(?:|${ID}(?:, *.+)?)\])\]$`, 'u');
const BLOCK_TITLE = /^\.(\.?[^ \t.].*)$/;
const MEDIA = /^(image|video|audio)::(\S|\S.*?\S)\[(.+)?\]$/;
const CONDITIONAL = /^(\\)?(ifdef|ifndef|ifeval|endif)::(\S*?(?:([,+])\S*?)?)\[(.+)?\]$/;
const INCLUDE = /^(\\)?include::([^\s[](?:[^[]*[^\s[])?)\[(.+)?\]$/;
const REVISION = /^(?:[^\d{]*(.*?),)? *(?!:)(.*?)(?: *(?!^),?: *(.*))?$/;

/** Every text up to a length that these pieces make. */
function* textsOf(pieces: readonly string[], length: number, start = ''): Generator<string> {
  yield start;
  if (length > 0) for (const piece of pieces) yield* textsOf(pieces, length - 1, start + piece);
}

/** Every text of the pieces for which a function and a pattern disagree. No line that is read ends in a blank. */
function disagreements(pieces: readonly string[], length: number, found: (text: string) => unknown, expected: (text: string) => unknown, before = ''): string[] {
  return [...textsOf(pieces, length, before)].filter((text) => !/[ \t]$/.test(text) && JSON.stringify(found(text)) !== JSON.stringify(expected(text)));
}

/** The level and text of a title by the pattern. */
function expectedTitle(text: string): unknown {
  const match = TITLE.exec(text);
  return match && [(match[1] ?? '').length - 1, match[2]];
}

/** The level and text of a title by the function. */
function foundTitle(text: string): unknown {
  const title = titleOf(text, undefined);
  return title && [title.level, title.text];
}

/** The id at the end of a title and what stands before it, by the pattern. */
function expectedTitleAnchor(text: string): unknown {
  const match = TITLE_ANCHOR.exec(text);
  return match === null || match[1] !== undefined ? null : [match[2], text.slice(0, match.index)];
}

/** The id at the end of a title and what stands before it, by the function. */
function foundTitleAnchor(text: string): unknown {
  const anchor = anchorAtEndOf(text);
  return anchor && [anchor.id, anchor.title];
}

/** The term, mark and text of an item by the pattern. */
function expectedTerm(text: string): unknown {
  const match = TERM.exec(text);
  return match && [match[1], match[2], match[3] ?? ''];
}

/** The term, mark and text of an item by the function. */
function foundTerm(text: string): unknown {
  const item = itemOf(text, ['dlist']);
  return item && [text.slice(item.term?.start, item.term?.end), item.marker, item.start === -1 ? '' : text.slice(item.start)];
}

/** A conditional directive by the pattern. */
function expectedConditional(text: string): unknown {
  const match = CONDITIONAL.exec(text);
  return match === null ? undefined : [match[2], match[3], match[5] ?? '', match[1] !== undefined];
}

/** An include directive by the pattern. */
function expectedInclude(text: string): unknown {
  const match = INCLUDE.exec(text);
  return match === null ? undefined : ['include', match[2], match[3] ?? '', match[1] !== undefined];
}

/** A directive by the function. */
function foundDirective(text: string): unknown {
  const directive = directiveOf(text);
  return directive === null ? undefined : [directive.name, directive.target, directive.text, directive.isEscaped];
}

/** What a revision line says by the pattern: its number, date and remark. */
function expectedRevision(text: string): unknown {
  const match = REVISION.exec(text);
  if (match === null) return null;
  const [, number = '', date = '', remark = ''] = match;
  const isNumber = number === '' && date.trim().startsWith('v');
  return [isNumber ? date.trim().slice(1) : number.trimEnd(), isNumber ? '' : date.trim(), remark.trimEnd()];
}

/** The same by the function. */
function foundRevision(text: string): unknown {
  const found = revisionAttributes(text);
  return found && ['revnumber', 'revdate', 'revremark'].map((name) => found.get(name) ?? '');
}

describe('one line taken by itself, compared with the patterns of Asciidoctor', () => {
  it('finds a title after its marker, without the marker repeated behind it', () => {
    expect(disagreements(['=', '#', ' ', 'a', '\t'], 7, foundTitle, expectedTitle)).toEqual([]);
    expect(disagreements(['=', ' ', 'a', '\u{2028}'], 4, foundTitle, expectedTitle, '==')).toEqual([]);
  });

  it('tells where the text of a title starts', () => {
    expect(titleOf('==  A ==', undefined)).toEqual({ level: 1, text: 'A', start: 4, isUnderlined: false });
  });

  it('takes a line for a title when the line below underlines it', () => {
    expect(titleOf('Title', '-----')).toEqual({ level: 1, text: 'Title', start: 0, isUnderlined: true });
    expect(titleOf('Title', '----')?.level).toBe(1);
    expect(titleOf('Title', '~~~~~~')?.level).toBe(2);
    expect(titleOf('Title', '---')).toBeNull();
    expect(titleOf('Title', '----=')).toBeNull();
    expect(disagreements(['a', '.', '-', ' ', '\u{2028}'], 5, (text) => titleOf(text, '-'.repeat(text.length || 1)) !== null, (text) => UNDERLINED.test(text))).toEqual([]);
  });

  it('takes the anchor off the end of a title', () => {
    expect(disagreements([' [[', ']]', 'a', ',', ' ', '\\', String.raw` \[[`], 6, foundTitleAnchor, expectedTitleAnchor, 'T')).toEqual([]);
    expect(anchorAtEndOf('Title [[id,Text]]')).toEqual({ id: 'id', start: 8, title: 'Title' });
  });

  it('knows the items of all lists', () => {
    const pieces = ['*', '-', '.', '1', 'i', 'X', ')', ' ', ':', ';', '/', '<', '>'];
    expect(disagreements(pieces, 5, isAnyItem, (text) => ANY_LIST.test(text))).toEqual([]);
  });

  it('finds the number, the date and the remark of a revision', () => {
    expect(disagreements([',', ':', ' ', '1', 'v', '\u{2028}'], 6, foundRevision, expectedRevision)).toEqual([]);
  });

  it('finds the term of a description list, its mark and its text', () => {
    expect(disagreements([':', ';', ' ', 'a', '/'], 8, foundTerm, expectedTerm)).toEqual([]);
    expect(disagreements([':', ';', ' ', 'a', '\u{2028}'], 7, foundTerm, expectedTerm)).toEqual([]);
  });

  it.each(Object.keys(SIBLING_TERMS))('finds the next term of a list with the mark %s', (mark) => {
    const pattern = SIBLING_TERMS[mark] ?? /$^/;
    const expected = (text: string) => pattern.exec(text)?.[1];
    const found = (text: string) => {
      const item = siblingItem(text, 'dlist', mark);
      return item === null ? undefined : text.slice(item.term?.start, item.term?.end);
    };
    expect(disagreements([':', ';', ' ', 'a', '/'], 8, found, expected)).toEqual([]);
    expect(disagreements([':', ';', ' ', 'a', '\u{2028}'], 7, found, expected)).toEqual([]);
  });

  it.each([
    ['1. a', '2. b', true],
    ['a. a', 'b. b', true],
    ['a. a', 'B. b', false],
    ['i) a', 'iv) b', true],
    ['i) a', 'IV) b', false],
    ['iX) a', 'X) b', true],
    ['. a', '.. b', false],
    ['1. a', '. b', false],
  ])('tells whether %s and %s are items of one list', (first, second, isSame) => {
    const marker = itemOf(first, ['olist'])?.marker ?? '';
    expect(siblingItem(second, 'olist', marker) !== null).toBe(isSame);
  });

  it('knows a break between blocks', () => {
    expect(disagreements(['-', '*', "'", '<', ' '], 8, isBreak, (text) => (text.startsWith(' ') ? INDENTED_BREAK.test(text) : BREAK.test(text)))).toEqual([]);
  });

  it('knows the lines above a block', () => {
    const pieces = ['[', ']', 'a', ',', ' ', '.', ':', '!', '\u{2028}'];
    expect(disagreements(pieces, 5, (text) => { const anchor = blockAnchorOf(text); return anchor === null ? undefined : [anchor.id, anchor.reference].join('|'); }, (text) => ANCHOR.exec(text)?.slice(1, 3).map((part) => part ?? '').join('|'))).toEqual([]);
    expect(disagreements(pieces, 5, (text) => attributeListOf(text) ?? undefined, (text) => ATTRIBUTE_LIST.exec(text)?.[1])).toEqual([]);
    expect(disagreements(pieces, 5, isAttributeLine, (text) => ATTRIBUTE_LINE.test(text), '[')).toEqual([]);
    expect(disagreements(pieces, 5, (text) => blockTitleOf(text) ?? undefined, (text) => BLOCK_TITLE.exec(text)?.[1])).toEqual([]);
    expect(disagreements(pieces, 5, (text) => entryOf(text) ?? undefined, (text) => {
      const match = ENTRY.exec(text);
      return match === null ? undefined : { name: match[1], value: match[2] ?? '' };
    }, ':')).toEqual([]);
  });

  it('knows the macros that stand as a block of their own', () => {
    expect(disagreements(['[', ']', 'a', ' ', ':'], 6, (text) => blockMacroOf(text)?.target, (text) => MEDIA.exec(text)?.[2], 'image::')).toEqual([]);
    expect(blockMacroOf('toc::[]')?.name).toBe('toc');
    expect(blockMacroOf('toc::x[]')).toBeNull();
  });

  it('knows the directives of the preprocessor', () => {
    const pieces = ['[', ']', 'a', ',', '+', ' '];
    for (const start of ['ifdef::', String.raw`\ifndef::`, 'ifeval::', 'endif::', 'endif:']) expect(disagreements(pieces, 5, foundDirective, expectedConditional, start)).toEqual([]);
    for (const start of ['include::', String.raw`\include::`]) expect(disagreements(pieces, 5, foundDirective, expectedInclude, start)).toEqual([]);
    expect(directiveOf('ifdef::x[text]')?.start).toBe(9);
  });
});

describe('a line that opens a delimited block', () => {
  it.each([
    ['--', 'open'], ['----', 'listing'], ['-------', 'listing'], ['....', 'literal'], ['====', 'example'], ['****', 'sidebar'], ['____', 'quote'],
    ['++++', 'pass'], ['|===', 'table'], ['|=====', 'table'], [',===', 'table'], [':===', 'table'], ['!===', 'table'], ['~~~~', 'open'], ['////', 'comment'],
  ])('knows %s, which the same line closes', (text, context) => {
    expect(fenceOf(text)).toMatchObject({ context, terminator: text });
  });

  it('closes a Markdown fence with three backticks, whatever language it names', () => {
    expect(fenceOf('```ruby')).toMatchObject({ context: 'fenced_code', terminator: '```' });
    expect(fenceOf('```')).toMatchObject({ context: 'fenced_code', terminator: '```' });
  });

  it.each(['-', '---', '~~~', '|==', '````', '----a', '--- -', '==== x', '|===|', '``', '``x', ''])('takes %p for no fence', (text) => {
    expect(fenceOf(text)).toBeNull();
  });
});

describe('a very long line', () => {
  const LENGTH = 200_000;

  // Asciidoctor's own patterns take minutes or for ever on some of these; here the run of the tests would show it.
  it.each([
    ['colons', ':'.repeat(LENGTH)],
    ['colons before a letter', `${':'.repeat(LENGTH)}a`],
    ['colons and semicolons', ':;'.repeat(LENGTH / 2)],
    ['marks inside words', 'a:::b'.repeat(LENGTH / 5)],
    ['spaces', `${' '.repeat(LENGTH)}x`],
    ['spaces in a title', `== a${' '.repeat(LENGTH)}x`],
    ['brackets', `${'['.repeat(LENGTH)}]`],
    ['anchors in a title', `== a${' [[b'.repeat(LENGTH / 4)}]]`],
    ['a macro without its end', `image::${'a['.repeat(LENGTH / 2)}`],
    ['a macro of brackets', `image::a${' ['.repeat(LENGTH / 2)}]`],
  ])('of %s is read at once', (_name, text) => {
    const answers = [
      titleOf(text, text), anchorAtEndOf(text), isAnyItem(text), siblingItem(text, 'dlist', '::'), entryOf(text), blockAnchorOf(text), attributeListOf(text), isBreak(text), blockMacroOf(text), directiveOf(text), fenceOf(text),
    ];
    expect(answers).toHaveLength(11);
  });
});
