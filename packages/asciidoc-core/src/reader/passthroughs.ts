import { behindCharacter } from './source-line';
import { NORMAL_SUBSTITUTIONS, resolveSubstitutions, type Substitution } from './substitutions';

/** A stretch of a text, from its first character to the one behind its last. */
type Range = readonly [from: number, to: number];

/** The parts of a text that go through steps of their own, such as `+text+` or `pass:[text]`. */
export interface Passthroughs {
  /** What stands between their marks, from left to right. */
  readonly all: readonly Range[];
  /** Those among them whose attribute references are replaced, once those of the text around them are. */
  readonly replaced: readonly Range[];
}

/** One that a search found, or marks that a backslash keeps from being one. */
interface Found {
  /** Behind its last character, where the search goes on. */
  readonly end: number;
  /** The first character of the passthrough, with its marks, its text and what is done to it; null for marks behind a backslash. */
  readonly taken: { readonly from: number; readonly text: Range; readonly steps: readonly Substitution[] } | null;
  /** A backslash that is left out, and the start of the list in front of it, or its own place without one. */
  readonly backslash: { readonly at: number; readonly listFrom: number } | null;
  /** What stands between two pluses in the compatibility mode, which mean nothing but keep the marks inside to themselves. */
  readonly apart?: Range;
}

/** Decides what a match that opens a passthrough is, and says null where nothing closes it. */
type Finder = (match: RegExpExecArray, end: number) => Found | null;

const WORD = String.raw`\p{Alphabetic}\p{N}\p{Pc}`;
const LIST = String.raw`\[([^\[\]]+)\]`;

/** Stands for the characters of a passthrough once it is found: neither a blank, nor part of a word or a mark. */
const TAKEN = '\u{96}';

/** What opens a passthrough that can stand anywhere: two or three marks, or a macro (`InlinePassMacroRx`). */
const ANYWHERE = new RegExp(String.raw`(?:(\\?)${LIST})?(\\{0,2})(\+\+\+?|\$\$)|(\\?)pass:([a-z]+(?:,[a-z-]+)*)?\[`, 'g');

/** What opens one between single marks, which cannot start in a word (`InlinePassRx`). */
const SINGLE = new RegExp(`(^|[^${WORD};:\\\\]|\\\\(?=\\[))(?:${LIST}(\\\\?))?\\+|()\\\\\\+|(?:^|[^${WORD};:\\\\])\\[((?:[^\\[\\]]+ )?x-)\\]\``, 'gmu');

/** The same in the compatibility mode, which a document with an underlined title is read in. */
const SINGLE_COMPATIBLE = new RegExp(`(^|[^${WORD}\`])(?:${LIST}(\\\\?))?\``, 'gmu');

/** What opens a formula (`InlineStemMacroRx`). */
const FORMULA = /(\\?)(?:stem|latexmath|asciimath):([a-z]+(?:,[a-z-]+)*)?\[/g;

const INKED = /\S/;

/** Without any of these there is no passthrough. */
const MARK = /[+`$[]/;
const NO_PASSTHROUGHS: Passthroughs = { all: [], replaced: [] };

/** Whether the list in front of the marks asks for their old meaning, in which the text goes through the usual steps. */
const isOldForm = (list: string | undefined): boolean => list === 'x-' || list?.endsWith(' x-') === true;

/** The steps a list in front of a bracket names. Where they matter here, text without one is only escaped. */
const stepsIn = (list: string | undefined, usual: readonly Substitution[]): readonly Substitution[] => resolveSubstitutions(list, usual, 'inline');

/** The first bracket that closes a macro: one without a backslash before it. */
function closingBracket(text: string, from: number, start: number): number {
  let at = text.indexOf(']', start);
  while (at > from && text[at - 1] === '\\') at = text.indexOf(']', at + 1);
  return at;
}

/** Finds the passthroughs that can stand anywhere, and those of macros. */
function markedIn(text: string, isCompatible: boolean): Finder {
  // Where nothing closes a mark, nothing does further down either.
  const unclosed = new Map<string, number>();
  const closeOf = (mark: string, from: number): number => {
    if ((unclosed.get(mark) ?? Infinity) <= from) return -1;
    const to = mark === ']' ? closingBracket(text, from, from) : text.indexOf(mark, from);
    if (to === -1) unclosed.set(mark, from);
    return to;
  };
  return ({ index, 1: before, 2: list, 3: slashes, 4: marks, 5: slash, 6: steps }, end) => {
    if (marks === undefined) {
      const to = closeOf(']', end);
      if (to === -1) return null;
      if (slash) return { end: to + 1, taken: null, backslash: { at: index, listFrom: index } };
      // Without a list of steps `pass:[]` takes the usual ones in Asciidoctor.js, although its documentation says none.
      return { end: to + 1, taken: { from: index, text: [end, to], steps: stepsIn(steps, NORMAL_SUBSTITUTIONS) }, backslash: null };
    }
    const start = end - marks.length;
    // Three marks that nothing closes are two and one that belongs to the text.
    for (const mark of marks === '+++' ? [marks, '++'] : [marks]) {
      const from = start + mark.length;
      const to = closeOf(mark, from);
      if (to === -1) continue;
      if (isCompatible && mark === '++') return { end: to + 2, taken: null, backslash: null, apart: [from, to] };
      const listFrom = start - slashes.length - (list === undefined ? 0 : list.length + 2);
      if (slashes !== '') return { end: to + mark.length, taken: null, backslash: { at: start - 1, listFrom: list === undefined ? start - 1 : listFrom } };
      const steps = mark === '++' && !before && isOldForm(list) ? NORMAL_SUBSTITUTIONS : [];
      return { end: to + mark.length, taken: { from: before ? start : listFrom, text: [from, to], steps }, backslash: before ? { at: index, listFrom: index } : null };
    }
    return null;
  };
}

/** Prepares to ask for the next mark that closes one, for places that mostly go from left to right. */
function closingMarks(text: string, mark: string, notBehind: RegExp): (from: number) => number | undefined {
  let at = -1;
  let asked = 0;
  const isClosing = (index: number): boolean => INKED.test(text[index - 1]) && !notBehind.test(text[index + 1] ?? '\n');
  return (from) => {
    if (at < from || from < asked) {
      asked = from;
      at = text.indexOf(mark, from);
      while (at !== -1 && !isClosing(at)) at = text.indexOf(mark, at + 1);
      if (at === -1) at = Infinity;
    }
    return at === Infinity ? undefined : at;
  };
}

/** Finds the passthroughs between single marks. */
function singleIn(text: string, isCompatible: boolean): Finder {
  const notBehind = new RegExp(isCompatible ? `[${WORD}\`]` : `[${WORD}]`, 'u');
  const closingPlus = closingMarks(text, '+', notBehind);
  const closingBacktick = closingMarks(text, '`', notBehind);
  return ({ index, 1: before, 2: list, 3: slash, 4: escaped, 5: oldList }, end) => {
    const mark = text[end - 1];
    const first = text[end] ?? ' ';
    const to = INKED.test(first) && !(isCompatible && first === '`') ? (mark === '+' ? closingPlus : closingBacktick)(end + 1) : undefined;
    if (to === undefined) return null;
    const written = list ?? oldList;
    const listFrom = end - 1 - (slash ? 1 : 0) - (written === undefined ? 0 : written.length + 2);
    if (slash) return { end: to + 1, taken: null, backslash: { at: end - 2, listFrom } };
    if (escaped !== undefined || (before === '\\' && !(isCompatible && list !== undefined))) return { end: to + 1, taken: null, backslash: { at: index, listFrom: index } };
    if (before === '\\') return { end: to + 1, taken: { from: end - 1, text: [end, to], steps: [] }, backslash: { at: index, listFrom: index } };
    return { end: to + 1, taken: { from: listFrom, text: [end, to], steps: mark === '+' && isOldForm(list) ? NORMAL_SUBSTITUTIONS : [] }, backslash: null };
  };
}

/** Finds formulas, whose text has at least one character. */
function formulasIn(text: string): Finder {
  let isClosed = true;
  return ({ index, 1: slash, 2: steps }, end) => {
    const to = isClosed ? closingBracket(text, end, end + 1) : -1;
    isClosed = to !== -1;
    if (!isClosed) return null;
    if (slash) return { end: to + 1, taken: null, backslash: { at: index, listFrom: index } };
    return { end: to + 1, taken: { from: index, text: [end, to], steps: stepsIn(steps, []) }, backslash: null };
  };
}

const inOrder = (one: Range, other: Range): number => one[0] - other[0];

const moved = ([from, to]: Range, by: number): Range => [from + by, to + by];

/** The parts of a stretch that are in none of some others, which are given from left to right. */
function* outside([start, end]: Range, others: readonly Range[]): Generator<Range> {
  let from = start;
  for (const [at, to] of others) {
    if (at > from) yield [from, at];
    from = to;
  }
  if (end > from) yield [from, end];
}

/** What to put in the place of a backslash, so that the characters around it still see each other as far as it matters. */
function standIn(text: string, { at, listFrom }: { readonly at: number; readonly listFrom: number }, copied: number): string {
  const before = text[listFrom - 1] ?? '\n';
  if (listFrom > copied && !'+`$'.includes(before)) return before;
  const behind = text[at + 1];
  return listFrom === at && /[a-z]/.test(behind) ? behind : TAKEN;
}

/**
 * Takes passthroughs out of a text with one search after the other, each of which sees what those before it left. The
 * text keeps its length, so that every character stays where it is but for a list that moves over a left out backslash.
 */
class PassthroughSearch {
  private readonly all: Range[] = [];
  private readonly replaced: Range[] = [];
  /** What the searches so far took, with the marks, from left to right. */
  private taken: Range[] = [];

  constructor(private text: string, private readonly isCompatible: boolean) {}

  read(): Passthroughs {
    this.takeAll();
    return { all: this.all.toSorted(inOrder), replaced: this.replaced.toSorted(inOrder) };
  }

  private takeAll(): void {
    this.search(ANYWHERE, markedIn(this.text, this.isCompatible));
    this.search(this.isCompatible ? SINGLE_COMPATIBLE : SINGLE, singleIn(this.text, this.isCompatible));
    this.search(FORMULA, formulasIn(this.text));
  }

  private search(pattern: RegExp, find: Finder): void {
    const { text, taken } = this;
    const opener = new RegExp(pattern);
    const now: Range[] = [];
    let left = '';
    let copied = 0;
    let next = 0;
    for (let match = opener.exec(text); match !== null; match = opener.exec(text)) {
      const passthrough = find(match, opener.lastIndex);
      opener.lastIndex = Math.max(passthrough?.end ?? 0, behindCharacter(text, match.index));
      if (passthrough === null) continue;
      if (passthrough.backslash !== null) {
        const { at, listFrom } = passthrough.backslash;
        left += text.slice(copied, listFrom) + standIn(text, passthrough.backslash, copied) + text.slice(listFrom, at);
        copied = at + 1;
      }
      if (passthrough.apart !== undefined) {
        const [start, end] = passthrough.apart;
        const inside = new PassthroughSearch(text.slice(start, end), this.isCompatible);
        inside.takeAll();
        for (const [ranges, found] of [[this.all, inside.all], [this.replaced, inside.replaced], [now, inside.taken]] as const) for (const range of found) ranges.push(moved(range, start));
        left += text.slice(copied, start) + inside.text;
        copied = end;
      }
      if (passthrough.taken === null) continue;
      const { from, text: inner, steps } = passthrough.taken;
      for (let before = taken[next]; before !== undefined && before[1] <= inner[0]; before = taken[++next]) now.push(before);
      const start = next;
      while ((taken[next]?.[0] ?? Infinity) < inner[1]) next++;
      this.keep(inner, taken.slice(start, next), steps);
      left += text.slice(copied, from) + TAKEN.repeat(passthrough.end - from);
      copied = passthrough.end;
      now.push([from, passthrough.end]);
    }
    this.text = left + text.slice(copied);
    this.taken = [...now, ...taken.slice(next)];
  }

  /** Notes the text of a passthrough, without those in it that were found before or that its own steps find. */
  private keep(inner: Range, before: readonly Range[], steps: readonly Substitution[]): void {
    for (const range of outside(inner, before)) this.all.push(range);
    if (!steps.includes('attributes')) return;
    const own = steps.includes('macros') ? passthroughsIn(this.text.slice(...inner), this.isCompatible) : { all: [], replaced: [] };
    const others = [...before, ...own.all.map((range) => moved(range, inner[0]))].toSorted(inOrder);
    for (const range of outside(inner, others)) this.replaced.push(range);
    for (const range of own.replaced) this.replaced.push(moved(range, inner[0]));
  }
}

/**
 * Finds the passthroughs of a text (`Substitutors.extractPassthroughs`).
 *
 * @param text - The whole text, as a passthrough can go over several lines.
 * @param isCompatible - Whether the attribute `compat-mode` is set.
 * @returns What they keep from the steps of the text.
 */
export function passthroughsIn(text: string, isCompatible: boolean): Passthroughs {
  return MARK.test(text) ? new PassthroughSearch(text, isCompatible).read() : NO_PASSTHROUGHS;
}

/**
 * Finds the stretch a character of a text is in.
 *
 * @param ranges - The stretches, from left to right.
 * @param at - The index of the character.
 * @returns The index of the stretch, or -1 for a character outside of all.
 */
export function rangeAt(ranges: readonly Range[], at: number): number {
  let low = 0;
  let high = ranges.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (ranges[middle][1] <= at) low = middle + 1;
    else high = middle;
  }
  return at >= (ranges[low]?.[0] ?? Infinity) ? low : -1;
}
