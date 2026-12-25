import { BLOCK_ATTRIBUTES_RE, DELIMITER_LINE_RE, keepsBlockAttributes, setextTitleLevel, verbatimRanges, VALUE_CONTINUATION_RE, type TextRange } from '@asciidocollab/asciidoc-core';
import { TextEdit } from '../../text/carry-over';

/** An edit of the name in a definition or reference, with the place of the whole. */
export interface PlacedEdit extends TextEdit {
  /** Where the definition or reference is; for one in the path of an include, where the include is. */
  readonly place: TextRange;
}

/** What a scan of a file found. */
export interface FoundPlaces {
  /** The edits of the definitions and references to change. */
  readonly edits: readonly PlacedEdit[];
  /** Where references stand that the scan knows to mean something else, though their text may be the same. */
  readonly others?: readonly TextRange[];
}

const TABLE_FENCE_RE = /^[|!,:]=/;
/** A conditional on one line, with what it holds. */
const LINE_CONDITION_RE = /^ifn?def::[^[]*\[(.+)\][ \t]*$/;
const CONDITION_START_RE = /^(?:ifn?def::[^[]*\[\]|ifeval::\[.*\])[ \t]*$/;
const INDENTED_RE = /^[ \t]/;
const PASS_RE = /pass:[a-z,+-]*\[/;
/** What may start or end a passthrough; a `+` between spaces, or within a word, does not. */
const PASSTHROUGH_MARK_RE = /\+{2,}|(?<=[^\s\w])\+|(?<=\w)\+(?!\w)|(?<!\S)\+(?=\S)|\$\$/g;
/** A passthrough that starts and ends on one line. */
const PASSTHROUGH_RE = /\+\+\+[^+]+\+\+\+|(?<!\+)\+\+[^+]+\+\+(?!\+)|(?<![\w+])\+[^\s+][^+]*(?<!\s)\+(?![\w+])|\$\$[^$]+\$\$/g;
const LIST_CONTINUATION = '+';
/** A comment of one line, and not the fence of a comment block. */
const COMMENT_LINE_RE = /^\/\/(?!\/\/)/;
const BARE_TERM_RE = /(?:::|;;)[ \t]*$/;
const DIRECTIVE_RE = /^(?:ifn?def|ifeval|endif)::/;
const CONDITION_END_RE = /^endif::/;

const ENTRY_RE = /^:!?\w[\w-]*!?:/;
const SECTION_TITLE_RE = /^(?:={1,6}|#{1,6})[ \t]+\S/;
const BLOCK_MACRO_RE = /^(?:image|video|audio|toc)::[^[]*\[.*\][ \t]*$/;
/** An anchor, or attributes that start with no style: a role, an id, an option, or a name with a value. */
const NO_STYLE_RE = /^\[(?:[[.#%\]]|[\w-]+ *=)/;
/** Styles whose block shows its lines as they are, or as verse. */
const RAW_STYLE_RE = /^\[ *(?:verse|source|listing|literal|pass|stem|latexmath|asciimath|comment|,)/;
/** A verse, or an attribute, which may stand for any. */
const READS_MORE_RE = /\{\w|^\[ *verse/;
const SUBS_THAT_READ_RE = /(?<!-)(?:attributes|macros|normal)/;

/** Whether an attribute line may have its block read attributes or macros; what `{name}` stands for may be set in another file. */
function mayReadMore(line: string): boolean {
  const subs = line.indexOf('subs');
  return READS_MORE_RE.test(line) || (subs !== -1 && SUBS_THAT_READ_RE.test(line.slice(subs)));
}

/** Follows a file line by line and collects where Asciidoctor may read what the scanners take for a code sample. */
class DoubtfulText {
  /** The stretches found so far. */
  readonly stretches: TextRange[] = [];
  /** Where the conditional blocks around the line start, innermost last. */
  private readonly conditions: number[] = [];
  /** The fences of the blocks around the line, each with the conditional block it stands in. */
  private readonly open = new Map<string, number | undefined>();
  private table: { readonly fence: string; readonly from: number; readonly region: number | undefined } | null = null;
  /** How many conditional blocks the sample stands in. */
  private sampleDepth = 0;
  private hasDirectives = true;
  /** The fence that closes the sample. */
  private sampleEnd = '';
  private readsMore = false;
  /**
   * How many of the conditional blocks that the attribute lines above stand in are still open; null when no
   * attribute lines wait for their block.
   */
  private attributesDepth: number | null = null;
  /** Whether the attribute lines may name a style. */
  private hasStyle = false;
  /** Whether the attribute lines may give a block of any kind the contents of a sample or verse. */
  private hasRawStyle = false;
  /** Whether a pass macro stands in the paragraph. */
  private hasPass = false;
  private isInText = false;
  private isFirstOfText = false;
  /** The lines since the last blank one: where they start, and which signs of a passthrough they hold. */
  private run = { from: 0, marks: 0, hasLoneMark: false };
  private isInEntry = false;
  private lineAbove = '';
  private textAbove = '';
  /** Two blank lines below a term without a text, only the lines of a block up to the next blank one belong to it. */
  private isBelowBareTerm = false;

  /**
   * Takes in a line of a code sample or comment.
   *
   * @returns False when the sample is none for sure, nor anything below it.
   */
  readInSample(line: string, at: number, sample: TextRange): boolean {
    if (sample.from === at) {
      if (this.continuesEntry()) {
        if (!COMMENT_LINE_RE.test(line)) return this.giveUp(this.table?.from ?? at);
        this.stretches.push(sample);
        this.lineAbove = line;
      }
      const mayBeText = this.isInStyledText() || this.mayUnderline(line) || this.isBelowBareTerm;
      if (mayBeText && !COMMENT_LINE_RE.test(line)) return this.giveUp(this.table?.from ?? at);
      // The scanners take no passthrough to go on into a sample or beyond it.
      if (!COMMENT_LINE_RE.test(line)) {
        this.run = { from: sample.to, marks: 0, hasLoneMark: false };
        this.lineAbove = '';
        this.textAbove = '';
        this.isBelowBareTerm = false;
      }
      // The render reads no directive in a comment, unless a block is around it or a region that it skips.
      this.hasDirectives = !line.startsWith('//') || this.open.size > 0 || this.table !== null || this.conditions.length > 0;
      this.sampleEnd = line.startsWith('```') ? '```' : line.trimEnd();
      this.sampleDepth = this.conditions.length;
      if (this.readsMore || (COMMENT_LINE_RE.test(line) && this.mayBeRead())) this.stretches.push(sample);
      if (!line.startsWith('//')) this.endAttributes();
    }
    const fence = line.trimEnd();
    // The end of a block around the sample ends the sample too, and the end of a table shows that the
    // scanners took the end of a sample in one of its cells for the start of another.
    if (this.open.has(fence) || this.table?.fence === fence) return this.giveUp(this.table?.from ?? sample.from);
    if (this.hasDirectives) this.readCondition(line, at);
    if (line.startsWith('ifeval::')) this.stretches.push({ from: at, to: at + line.length });
    const isLast = at + line.length >= sample.to;
    const isOpen = isLast && !COMMENT_LINE_RE.test(line) && (sample.from === at || fence !== this.sampleEnd);
    // A fence in a region the render skips is none, and what ends a sample without a fence depends on what is around it.
    if (isOpen || this.conditions.length < this.sampleDepth || (isLast && this.conditions.length !== this.sampleDepth)) {
      return this.giveUp(this.table?.from ?? sample.from);
    }
    return true;
  }

  /**
   * Takes in any other line.
   *
   * @returns False when nothing from here on is sure.
   */
  read(line: string, at: number): boolean {
    this.readPassthroughs(line, at);
    this.readCondition(line, at);
    const held = LINE_CONDITION_RE.exec(line)?.[1] ?? line;
    // The render never sees a line that starts or ends a region, and of a conditional on one line only what it holds.
    const isSeen = held !== line || !DIRECTIVE_RE.test(line);
    if (this.continuesEntry()) {
      // Whatever the line looks like, it is read where the attribute is used.
      this.stretches.push({ from: at, to: at + line.length });
      // In a paragraph an entry is text like any other, unless the render skips the lines above it.
      if (!this.isInText) {
        if (isSeen) this.lineAbove = held;
        return true;
      }
    } else if (isSeen) {
      this.isInEntry = ENTRY_RE.test(held);
    }
    if (this.isTitle(line)) {
      this.endAttributes();
      this.lineAbove = '';
      return true;
    }
    if (DELIMITER_LINE_RE.test(held)) {
      const isEndOfBlockAround = this.table !== null && this.open.has(line.trimEnd());
      if (held !== line || isEndOfBlockAround || this.isInStyledText()) return this.giveUp(this.table?.from ?? at);
      if (!this.readFence(line.trimEnd(), at, at + line.length)) return false;
      this.endAttributes();
    } else if (BLOCK_ATTRIBUTES_RE.test(held)) {
      if (this.isInStyledText()) return this.giveUp(this.table?.from ?? at);
      this.isInText = false;
      this.attributesDepth ??= this.conditions.length;
      this.hasStyle ||= !NO_STYLE_RE.test(held);
      this.hasRawStyle ||= RAW_STYLE_RE.test(held);
      this.readsMore ||= mayReadMore(held);
    } else if (line.trim() === '' || (this.isInText && !this.hasPass && line.trimEnd() === LIST_CONTINUATION)) {
      if (this.isInText) this.endAttributes();
    } else if (BLOCK_MACRO_RE.test(line) && !this.isInText && !this.hasRawStyle) {
      if (this.readsMore) this.stretches.push({ from: at, to: at + line.length });
      this.endAttributes();
    } else if (!keepsBlockAttributes(held)) {
      // Whether the attributes are for this text depends on the condition.
      if (held !== line && this.attributesDepth !== null) return this.giveUp(this.table?.from ?? at);
      this.isFirstOfText = !this.isInText;
      this.isInText = true;
      this.hasPass ||= PASS_RE.test(line);
    }
    // Without the macros, a block shows a passthrough as text. The preview reads one without names of its
    // own as any text, unlike the PDF, and one within a formula is read as well.
    if (this.isInText && (this.readsMore || this.hasPass)) this.stretches.push({ from: at, to: at + line.length });
    this.isBelowBareTerm = line.trim() === '' && (this.isBelowBareTerm || (this.lineAbove.trim() === '' && BARE_TERM_RE.test(this.textAbove)));
    if (line.trim() !== '') this.textAbove = line;
    if (isSeen) this.lineAbove = held;
    return true;
  }

  /** Marks a run of lines in which the scanners may pair the end of one passthrough, or a lone `+`, with another. */
  private readPassthroughs(line: string, at: number): void {
    if (line.trim() === '') {
      this.run = { from: at + line.length + 1, marks: 0, hasLoneMark: false };
      return;
    }
    const wasDoubtful = this.run.hasLoneMark && this.run.marks > 1;
    this.run.marks += line.match(PASSTHROUGH_MARK_RE)?.length ?? 0;
    this.run.hasLoneMark ||= line.replaceAll(PASSTHROUGH_RE, '').search(PASSTHROUGH_MARK_RE) !== -1;
    if (this.run.hasLoneMark && this.run.marks > 1) this.stretches.push({ from: wasDoubtful ? at : this.run.from, to: at + line.length });
  }

  /** Takes in the end of the file. */
  end(): void {
    if (this.table !== null) this.giveUp(this.table.from);
  }

  /**
   * Which characters divide the cells of a table, and which cells hold blocks, is not followed, nor what an
   * open block or quote makes of its lines when it has the style of another: all of these are doubtful.
   *
   * @returns False when nothing from here on is sure.
   */
  private readFence(fence: string, at: number, to: number): boolean {
    if (this.table !== null) {
      if (this.table.fence !== fence) return true;
      const { from, region } = this.table;
      // Opened and closed in different regions, it may be one table with two starts, or still be open.
      if (region !== this.conditions.at(-1)) return this.giveUp(from);
      this.stretches.push({ from, to });
      this.table = null;
    } else if (TABLE_FENCE_RE.test(fence) || this.readsMore || this.hasRawStyle) {
      this.table = { fence, from: at, region: this.conditions.at(-1) };
    } else if (!this.open.has(fence)) {
      this.open.set(fence, this.conditions.at(-1));
    } else if (this.open.get(fence) === this.conditions.at(-1)) {
      this.open.delete(fence);
    }
    return true;
  }

  private readCondition(line: string, at: number): void {
    if (CONDITION_START_RE.test(line)) this.conditions.push(at);
    else if (CONDITION_END_RE.test(line)) this.conditions.pop();
    if (this.attributesDepth !== null) this.attributesDepth = Math.min(this.attributesDepth, this.conditions.length);
  }

  /** The block below attribute lines was reached, unless it stands in a region the render may skip. */
  private endAttributes(): void {
    this.isInText = false;
    this.hasPass = false;
    // In a region the render may skip, only the attributes from there are used up.
    if (this.attributesDepth !== null && this.conditions.length > this.attributesDepth) return;
    this.attributesDepth = null;
    this.readsMore = false;
    this.hasStyle = false;
    this.hasRawStyle = false;
  }

  /** The title of a section, on one line or the second of two. None stands in a block, or for sure below its attributes. */
  private isTitle(line: string): boolean {
    if (this.open.size > 0 || this.table !== null || this.readsMore || this.hasRawStyle) return false;
    return (this.isFirstOfText && this.mayUnderline(line)) || (!this.isInText && SECTION_TITLE_RE.test(line));
  }

  /** What looks like a comment is text in a verse, and below an indented line of a list item. */
  private mayBeRead(): boolean {
    return this.hasRawStyle || (this.isInText && INDENTED_RE.test(this.lineAbove));
  }

  /** In a paragraph with a style, such as `[source]` or `[NOTE]`, a fence or attribute line is one like any other. */
  private isInStyledText(): boolean {
    return this.isInText && this.hasStyle;
  }

  /** Whether the line is one more of the value of an attribute entry. */
  private continuesEntry(): boolean {
    return this.isInEntry && VALUE_CONTINUATION_RE.test(this.lineAbove);
  }

  /** Whether a fence may be the second line of a section title instead. */
  private mayUnderline(fence: string): boolean {
    return this.isInText && setextTitleLevel(this.lineAbove, fence) !== null;
  }

  private giveUp(from: number): false {
    // A lone `+` above may pair with one below.
    this.stretches.push({ from: this.run.hasLoneMark ? Math.min(from, this.run.from) : from, to: Infinity });
    return false;
  }
}

/** Every stretch of a file where the scanners can not be relied on to tell code samples from text. */
function doubtfulStretches(content: string): readonly TextRange[] {
  const doubtful = new DoubtfulText();
  const samples = verbatimRanges(content);
  let sample = 0;
  let at = 0;
  for (const line of content.split('\n')) {
    while (sample < samples.length && samples[sample].to < at) sample += 1;
    const isInSample = sample < samples.length && samples[sample].from <= at;
    if (!(isInSample ? doubtful.readInSample(line, at, samples[sample]) : doubtful.read(line, at))) return doubtful.stretches;
    at += line.length + 1;
  }
  doubtful.end();
  return doubtful.stretches;
}

/**
 * Finds more places to change where the scanners can not be relied on: in tables, in a paragraph with a
 * `pass:[…]`, in a block whose attributes may have it read more or less than others, and below a fence that may not open or close what it
 * seems to. There, and only there, the very text of a definition or reference found elsewhere in the file
 * is taken for another one, unless a backslash escapes it. Everywhere else the scan decides, so that code
 * samples and prose stay as they are. Only conditions are read in a code sample too.
 *
 * @param content - The text that was scanned.
 * @param found - What the scan found.
 * @returns The further edits, which may repeat or overlap some of those.
 */
export function editsOfSameText(content: string, { edits, others = [] }: FoundPlaces): TextEdit[] {
  const otherPlaces = new Set(others.map(({ from }) => from));
  // By their text, the definitions and references found, with the edits in each as offsets into the text.
  const byText = new Map<string, Map<number, TextEdit>>();
  for (const { place, from, to, insert } of edits) {
    const text = content.slice(place.from, place.to);
    const inText = byText.get(text) ?? new Map<number, TextEdit>();
    byText.set(text, inText);
    // The first one counts: below another `:imagesdir:`, the same text may have to change in another way.
    if (!inText.has(from - place.from)) inText.set(from - place.from, { from: from - place.from, to: to - place.from, insert });
  }
  if (byText.size === 0) return [];
  const more = new Map<number, TextEdit>();
  const change = (text: string, inText: ReadonlyMap<number, TextEdit>, stretch: TextRange, before: string): void => {
    const read = content.slice(stretch.from, stretch.to);
    for (let next = read.indexOf(text); next !== -1; next = read.indexOf(text, next + text.length)) {
      const found = stretch.from + next;
      if (otherPlaces.has(found) || content[found - 1] === '\\' || !content.endsWith(before, found)) continue;
      for (const { from, to, insert } of inText.values()) {
        if (!more.has(found + from)) more.set(found + from, { from: found + from, to: found + to, insert });
      }
    }
  };
  const stretches = doubtfulStretches(content);
  for (const [text, inText] of byText) {
    for (const stretch of stretches) change(text, inText, stretch, '');
    if (/^ifn?def::/.test(text)) change(text, inText, { from: 0, to: content.length }, '\n');
  }
  return [...more.values()];
}
