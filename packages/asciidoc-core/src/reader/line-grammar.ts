/**
 * What one line can be, taken by itself. Each function answers as the pattern of Asciidoctor it names (`rx.js`,
 * `parser.js`) does, for a line without blanks at its end, as lines are read. Those whose pattern takes ever longer on a long line look for the marks by hand instead, so that no
 * line can hold up the reader.
 */

const WORD = String.raw`\p{Alphabetic}\p{N}\p{Pc}`;
const ID = String.raw`[\p{Alphabetic}_:][${WORD}\-:.]*`;

const isBlankCharacter = (character: string | undefined): boolean => character === ' ' || character === '\t';

/** A character JavaScript takes for the end of a line, which the `.` of a pattern does not match. */
const INNER_BREAK = /[\r\u{2028}\u{2029}]/u;

/** Where the first character of a text stands that is no space or tab. */
function firstInked(text: string, from = 0): number {
  let at = from;
  while (isBlankCharacter(text[at])) at++;
  return at;
}

/** Whether a text is one character over and over. */
function isUniform(text: string, character: string | undefined): boolean {
  for (let index = 0; index < text.length; index++) if (text[index] !== character) return false;
  return true;
}

// ── Fences ──────────────────────────────────────────────────────────────────

/** The kind of block a fence opens, before a style changes it. */
export type FenceContext = 'open' | 'listing' | 'literal' | 'example' | 'sidebar' | 'quote' | 'pass' | 'table' | 'comment' | 'fenced_code';

/** A line that opens a delimited block. */
export interface Fence {
  /** What the block is without a style. */
  readonly context: FenceContext;
  /** The styles that make the block one of another kind. */
  readonly styles: ReadonlySet<string>;
  /** The line that closes the block. */
  readonly terminator: string;
}

const NO_STYLES: ReadonlySet<string> = new Set();
const FENCES: ReadonlyMap<string, readonly [FenceContext, ReadonlySet<string>]> = new Map([
  ['--', ['open', new Set(['comment', 'example', 'literal', 'listing', 'pass', 'quote', 'sidebar', 'source', 'verse', 'admonition', 'abstract', 'partintro'])]],
  ['----', ['listing', new Set(['literal', 'source'])]],
  ['....', ['literal', new Set(['listing', 'source'])]],
  ['====', ['example', new Set(['admonition'])]],
  ['****', ['sidebar', NO_STYLES]],
  ['____', ['quote', new Set(['verse'])]],
  ['++++', ['pass', new Set(['stem', 'latexmath', 'asciimath'])]],
  ['|===', ['table', NO_STYLES]],
  [',===', ['table', NO_STYLES]],
  [':===', ['table', NO_STYLES]],
  ['!===', ['table', NO_STYLES]],
  ['~~~~', ['open', new Set(['abstract', 'partintro'])]],
  ['////', ['comment', NO_STYLES]],
  ['```', ['fenced_code', NO_STYLES]],
]);

/**
 * The block a line opens as its fence (`Parser.isDelimitedBlock`).
 *
 * @param text - The line.
 * @returns The fence, or null for a line that is none.
 */
export function fenceOf(text: string): Fence | null {
  if (text.length < 2 || text.length === 3 && text !== '```') return null;
  const isMarkdown = text.startsWith('```');
  if (isMarkdown && text[3] === '`') return null;
  const tip = isMarkdown ? '```' : text.slice(0, 4);
  const found = FENCES.get(tip);
  if (found === undefined) return null;
  const terminator = isMarkdown ? tip : text;
  if (terminator.length > 4 && !isUniform(terminator.slice(4), tip[3])) return null;
  return { context: found[0], styles: found[1], terminator };
}

/**
 * Whether a line of slashes opens or closes a block of comment.
 *
 * @param text - The line.
 * @returns True for four or more slashes and nothing else.
 */
export function isCommentFence(text: string): boolean {
  return text.length > 3 && isUniform(text, '/');
}

/**
 * Whether a line is a comment of its own.
 *
 * @param text - The line, without blanks at its end.
 * @returns True after two slashes, and false after three.
 */
export function isLineComment(text: string): boolean {
  return text.startsWith('//') && text[2] !== '/';
}

// ── Titles ──────────────────────────────────────────────────────────────────

const UNDERLINE_LEVELS: ReadonlyMap<string, number> = new Map([['=', 0], ['-', 1], ['~', 2], ['^', 3], ['+', 4]]);
const LETTER_OR_DIGIT = /[\p{Alphabetic}\p{N}]/u;

/** A section title on its line, or with the line below it as its underline. */
export interface TitleLine {
  /** Its level as written, 0 for the title of a document or part. */
  readonly level: number;
  /** Without the marker, and without the one repeated behind it. */
  readonly text: string;
  /** Where the text starts in the line. */
  readonly start: number;
  /** Whether the line below is part of it. */
  readonly isUnderlined: boolean;
}

/** A title after its marker (`ExtAtxSectionTitleRx`), with the marker repeated after it left out. */
function markedTitle(text: string): TitleLine | null {
  const marker = text[0];
  if (marker !== '=' && marker !== '#') return null;
  let length = 1;
  while (text[length] === marker) length++;
  if (length > 6 || !isBlankCharacter(text[length])) return null;
  const start = firstInked(text, length);
  if (start === text.length || INNER_BREAK.test(text)) return null;
  let end = text.length;
  const close = end - length;
  if (close > start + 1 && isBlankCharacter(text[close - 1]) && isUniform(text.slice(close), marker)) {
    end = close;
    while (isBlankCharacter(text[end - 1])) end--;
    if (end <= start) end = text.length;
  }
  return { level: length - 1, text: text.slice(start, end), start, isUnderlined: false };
}

/**
 * Whether a line may be a title for what stands below it (`SetextSectionTitleRx`).
 *
 * @param text - The line.
 * @returns False for a line without a letter or digit, among others.
 */
export const canBeUnderlined = (text: string): boolean => !text.startsWith('.') && LETTER_OR_DIGIT.test(text) && !INNER_BREAK.test(text);

/**
 * The section title a line holds (`Parser.isSectionTitle`).
 *
 * @param text - The line.
 * @param below - The line below it, which may underline it.
 * @returns The title, or null.
 */
export function titleOf(text: string, below: string | undefined): TitleLine | null {
  const marked = markedTitle(text);
  if (marked !== null || below === undefined || below === '') return marked;
  const level = UNDERLINE_LEVELS.get(below[0] ?? '');
  if (level === undefined || Math.abs(text.length - below.length) > 1 || !isUniform(below, below[0])) return null;
  return canBeUnderlined(text) ? { level, text, start: 0, isUnderlined: true } : null;
}

const TITLE_ANCHOR_START = new RegExp(String.raw` (\\)?\[\[(${ID})(?=(,?))`, 'gu');

/** The id a title ends with, as in `== Title [[id]]`. */
export interface TitleAnchor {
  /** What a cross reference names. */
  readonly id: string;
  /** Where the id starts in the title. */
  readonly start: number;
  /** The title without it. */
  readonly title: string;
}

/**
 * Takes the anchor off the end of a title (`InlineSectionAnchorRx`).
 *
 * @param title - The text of the title.
 * @returns The anchor, or null where there is none or a backslash turns it into text.
 */
export function anchorAtEndOf(title: string): TitleAnchor | null {
  if (!title.endsWith(']]')) return null;
  const close = title.length - 2;
  for (const match of title.matchAll(TITLE_ANCHOR_START)) {
    const end = match.index + match[0].length;
    if (match[3] === ',' ? end + 1 < close : end === close) {
      const id = match[2] ?? '';
      return match[1] === undefined ? { id, start: end - id.length, title: title.slice(0, match.index) } : null;
    }
  }
  return null;
}

// ── Lists ───────────────────────────────────────────────────────────────────

/** The four kinds of list, named as Asciidoctor names them. */
export type ListType = 'ulist' | 'olist' | 'dlist' | 'colist';

/** A line that starts an item of a list. */
export interface ItemLine {
  /** Which of the four it belongs to. */
  readonly type: ListType;
  /** What an item of the same list starts with, such as `**` or `1.`; every item of a kind of number has the same. */
  readonly marker: string;
  /** Where the text of the item starts, or -1 for a term without text on its line. */
  readonly start: number;
  /** Where the term of a description list stands. */
  readonly term?: { readonly start: number; readonly end: number };
}

const BULLET = /^[ \t]*(-|\*+|\u2022)[ \t]+/;
const NUMBER = /^[ \t]*(\.+|\d+\.|[A-Za-z]\.|[IVXivx]+\))[ \t]+/;
const CALLOUT = /^<(?:\d+|\.)>[ \t]+/;
const ITEM_STARTS: Readonly<Record<Exclude<ListType, 'dlist'>, RegExp>> = { ulist: BULLET, olist: NUMBER, colist: CALLOUT };

/** The marker all items of an ordered list share, whatever their number (`Parser.resolveOrderedListMarker`). */
function commonMarker(marker: string): string {
  if (marker.startsWith('.')) return marker;
  if (/^\d/.test(marker)) return '1.';
  if (marker.endsWith('.')) return marker < 'a' ? 'A.' : 'a.';
  // Asciidoctor looks for one small numeral before it looks for a capital one.
  if (/[ivx]\)$/.test(marker)) return 'i)';
  return 'I)';
}

/** A term and the mark behind it, `::`, `:::`, `::::` or `;;`. */
interface TermLine {
  readonly start: number;
  readonly end: number;
  readonly mark: string;
}

/** Whether the mark behind a term stands at a place, with a blank or the end of the line behind it. */
const isMarkAt = (text: string, at: number, mark: string): boolean =>
  text.startsWith(mark, at) && (at + mark.length === text.length || isBlankCharacter(text[at + mark.length]));

/**
 * Finds the term of a description list. The mark is the end of a run of colons or semicolons that a blank or the end of
 * the line follows; what is left of a longer run belongs to the term.
 *
 * @param text - The line.
 * @param mark - The mark of the list (`DescriptionListSiblingRx`). If it is made of colons, no term ends in one, but one
 *   can end in a line separator. Without it, any mark counts (`DescriptionListRx`).
 * @returns The term, or null.
 */
function termOf(text: string, mark?: string): TermLine | null {
  if (!text.includes('::') && !text.includes(';;')) return null;
  if (isLineComment(text)) return null;
  const start = firstInked(text);
  let single: TermLine | null = null;
  for (let run = start; run < text.length; ) {
    const character = text[run];
    let end = run + 1;
    if (character !== ':' && character !== ';') {
      // A term does not go on behind such a character, but the text behind its mark does.
      if (run > start && INNER_BREAK.test(character ?? '')) return mark?.startsWith(':') && isMarkAt(text, end, mark) ? { start, end, mark } : single;
      run = end;
      continue;
    }
    while (text[end] === character) end++;
    const from = Math.max(start + 1, run, end - (character === ':' ? 4 : 2));
    run = end;
    if (end - from < 2 || (end < text.length && !isBlankCharacter(text[end]))) continue;
    const term = { start, end: from, mark: text.slice(from, end) };
    if (mark === undefined) return term;
    if (term.mark !== mark || (character === ':' && text[from - 1] === ':')) continue;
    // Of a term that is one character, the pattern first looks for a mark further on.
    if (character === ';' || from > start + 1) return term;
    single = term;
  }
  return single;
}

/** Where the text behind a term starts. */
function afterTerm(text: string, term: TermLine): number {
  const start = firstInked(text, term.end + term.mark.length);
  return start < text.length ? start : -1;
}

/**
 * The item of a list a line starts.
 *
 * @param text - The line.
 * @param types - The kinds of list to look for.
 * @returns The item, or null.
 */
export function itemOf(text: string, types: readonly ListType[]): ItemLine | null {
  for (const type of types) {
    if (type === 'dlist') {
      const term = termOf(text);
      if (term !== null) return { type, marker: term.mark, start: afterTerm(text, term), term };
      continue;
    }
    const match = ITEM_STARTS[type].exec(text);
    if (match !== null) return { type, marker: type === 'olist' ? commonMarker(match[1] ?? '') : (match[1] ?? '<1>'), start: match[0].length };
  }
  return null;
}

/** The kinds of list that can stand in an item of another. */
export const NESTABLE_LISTS: readonly ListType[] = ['ulist', 'olist', 'dlist'];

/** Every kind of list. A callout comes first, as its text can end like a term. */
export const ALL_LISTS: readonly ListType[] = ['colist', 'ulist', 'olist', 'dlist'];

/**
 * Whether a line starts an item of any list (`AnyListRx`).
 *
 * @param text - The line.
 * @returns True for an item.
 */
export function isAnyItem(text: string): boolean {
  return itemOf(text, ALL_LISTS) !== null;
}

/**
 * The next item of a list that is open (`Parser.isSiblingListItem`).
 *
 * @param text - The line.
 * @param type - The kind of the list.
 * @param marker - The marker of its items.
 * @returns The item, or null for a line that starts none of this list.
 */
export function siblingItem(text: string, type: ListType, marker: string): ItemLine | null {
  if (type !== 'dlist') {
    const item = itemOf(text, [type]);
    return item?.marker === marker ? item : null;
  }
  const term = termOf(text, marker);
  return term === null ? null : { type, marker, start: afterTerm(text, term), term };
}

// ── Lines between and above blocks ──────────────────────────────────────────

const ENTRY = new RegExp(String.raw`^:(!?[${WORD}][^:]*):(?:[ \t]+(.*))?$`, 'u');
const BLOCK_ANCHOR = new RegExp(String.raw`^\[\[(?:|(${ID})(?:, *(.+))?)\]\]$`, 'u');
const ATTRIBUTE_LIST_START = new RegExp(String.raw`^\[[${WORD}.#%{,"']`, 'u');

/** An attribute entry as it is written, before its wrapped lines are joined. */
export interface EntryLine {
  /** With the `!` that unsets the attribute, where there is one. */
  readonly name: string;
  /** The rest of the line, empty without one. */
  readonly value: string;
}

/**
 * The attribute entry on a line (`AttributeEntryRx`).
 *
 * @param text - The line.
 * @returns The entry, or null.
 */
export function entryOf(text: string): EntryLine | null {
  const match = text.startsWith(':') ? ENTRY.exec(text) : null;
  return match === null ? null : { name: match[1] ?? '', value: match[2] ?? '' };
}

/** What a line such as `[[id,text]]` says. */
export interface BlockAnchor {
  /** Empty for `[[]]`, which takes the id away. */
  readonly id: string;
  /** What the render puts in the place of a reference to it; empty without one. */
  readonly reference: string;
}

/**
 * The anchor a line gives the block below it (`BlockAnchorRx`).
 *
 * @param text - The line.
 * @returns What it says, or null for a line that is no anchor.
 */
export function blockAnchorOf(text: string): BlockAnchor | null {
  const match = text.startsWith('[[') ? BLOCK_ANCHOR.exec(text) : null;
  return match === null ? null : { id: match[1] ?? '', reference: match[2] ?? '' };
}

/**
 * The list of attributes a line gives the block below it (`BlockAttributeListRx`).
 *
 * @param text - The line.
 * @returns What stands between the brackets, or null.
 */
export function attributeListOf(text: string): string | null {
  if (text === '[]') return '';
  return text.endsWith(']') && ATTRIBUTE_LIST_START.test(text) && !INNER_BREAK.test(text) ? text.slice(1, -1) : null;
}

/**
 * Whether a line belongs to the block below it by its brackets (`BlockAttributeLineRx`).
 *
 * @param text - The line, which starts with a colon if it holds one.
 * @returns True for an anchor or a list of attributes.
 */
export function isAttributeLine(text: string): boolean {
  return text.startsWith('[') && (attributeListOf(text) !== null || blockAnchorOf(text) !== null);
}

/**
 * The title a line gives the block below it (`BlockTitleRx`).
 *
 * @param text - The line.
 * @returns The title, or null.
 */
export function blockTitleOf(text: string): string | null {
  return /^\.\.?[^ \t.].*$/.test(text) ? text.slice(1) : null;
}

/**
 * Whether a line is indented and so may be literal text.
 *
 * @param text - The line.
 * @returns True after a space or a tab.
 */
export function isIndented(text: string): boolean {
  return isBlankCharacter(text[0]);
}

/**
 * Whether a line starts a literal paragraph that belongs to a list item (`LiteralParagraphRx`).
 *
 * @param text - The line.
 * @returns False for an indented line with a line separator in it, which ends the item although it is literal by itself.
 */
export const isLiteralInItem = (text: string): boolean => isIndented(text) && !INNER_BREAK.test(text);

/** Whether a text is three of a character with the same number of spaces between them, as in `* * *`. */
function isMarkdownBreak(text: string): boolean {
  const character = text[0];
  if ((character !== '-' && character !== '*' && character !== '_') || text.length % 2 === 0) return false;
  const middle = (text.length - 1) / 2;
  if (middle === 0 || text[middle] !== character || text.at(-1) !== character) return false;
  return isUniform(text.slice(1, middle), ' ') && isUniform(text.slice(middle + 1, -1), ' ');
}

/**
 * Whether a line is a break between blocks (`ExtLayoutBreakRx`, and `MarkdownThematicBreakRx` where it is indented).
 *
 * @param text - The line.
 * @returns True for a rule or a page break.
 */
export function isBreak(text: string): boolean {
  if (text.startsWith(' ')) {
    // Behind a tab it is an item of a list.
    const indent = /^ {1,3}(?! )/.exec(text)?.[0].length;
    return indent !== undefined && isMarkdownBreak(text.slice(indent));
  }
  return (text.length > 2 && (text[0] === "'" || text[0] === '<') && isUniform(text, text[0])) || isMarkdownBreak(text);
}

/** A block macro that stands on its own line. */
export interface BlockMacro {
  /** What it puts there. */
  readonly name: 'image' | 'video' | 'audio' | 'toc';
  /** The file or address, empty for `toc`. */
  readonly target: string;
  /** Where the text between its brackets starts. */
  readonly start: number;
}

const MEDIA_MACROS: ReadonlyArray<Exclude<BlockMacro['name'], 'toc'>> = ['image', 'video', 'audio'];

const isSpace = (character: string | undefined): boolean => character === undefined || /\s/.test(character);

/**
 * The macro of Asciidoctor's own a line holds as a block (`BlockMediaMacroRx`, `BlockTocMacroRx`).
 *
 * @param text - The line.
 * @returns The macro, or null for text.
 */
export function blockMacroOf(text: string): BlockMacro | null {
  if (!text.endsWith(']') || INNER_BREAK.test(text)) return null;
  if (text.startsWith('toc::[')) return { name: 'toc', target: '', start: 'toc::['.length };
  const name = MEDIA_MACROS.find((macro) => text.startsWith(`${macro}::`));
  if (name === undefined) return null;
  const start = name.length + 2;
  if (isSpace(text[start])) return null;
  for (let at = text.indexOf('[', start + 1); at !== -1; at = text.indexOf('[', at + 1)) {
    if (!isSpace(text[at - 1])) return { name, target: text.slice(start, at), start: at + 1 };
  }
  return null;
}

// ── Lines of the preprocessor ───────────────────────────────────────────────

/** An include or conditional directive, or one that a backslash turns into text. */
export interface Directive {
  /** What it is told to do. */
  readonly name: 'include' | 'ifdef' | 'ifndef' | 'ifeval' | 'endif';
  /** What stands before the bracket: a file, or the names of attributes. */
  readonly target: string;
  /** What stands between the brackets, and where it starts in the line. */
  readonly text: string;
  /** Where that starts in the line. */
  readonly start: number;
  /** Whether a backslash before it makes it text. */
  readonly isEscaped: boolean;
}

const DIRECTIVE = /^\\?(include|ifdef|ifndef|ifeval|endif)::/;
const DIRECTIVE_NAMES: ReadonlyArray<Directive['name']> = ['include', 'ifdef', 'ifndef', 'ifeval', 'endif'];

/**
 * The directive on a line (`ConditionalDirectiveRx`, `IncludeDirectiveRx`).
 *
 * @param text - The line.
 * @returns The directive, or null.
 */
export function directiveOf(text: string): Directive | null {
  if (!text.endsWith(']') || (text[0] !== 'i' && text[0] !== 'e' && text[0] !== '\\')) return null;
  const match = DIRECTIVE.exec(text);
  const at = match === null ? -1 : text.indexOf('[', match[0].length);
  if (match === null || at === -1) return null;
  const target = text.slice(match[0].length, at);
  const name = DIRECTIVE_NAMES.find((known) => known === match[1]) ?? 'include';
  if (INNER_BREAK.test(name === 'include' ? text.slice(at) : text)) return null;
  if (name === 'include' ? isSpace(target[0]) || isSpace(target.at(-1)) : /\s/.test(target)) return null;
  return { name, target, text: text.slice(at + 1, -1), start: at + 1, isEscaped: text.startsWith('\\') };
}
