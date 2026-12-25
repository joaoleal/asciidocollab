/**
 * Section-heading detection and auto-id generation. `realSectionTitles` locates the title lines
 * that are genuine section titles (at a block boundary, not absorbed into a paragraph);
 * `headingToId` slugifies a title into its Asciidoctor auto-id honouring `idprefix`/`idseparator`.
 * The single authority for both — the symbol extractor and completions reuse it rather than
 * re-deriving headings/ids. The single copy shared by the server (@asciidocollab/domain) and the editor (apps/web).
 */
import { singleLineConditional } from '../conditional-regions';
import { DELIMITER_LINE_RE, BLOCK_ATTRIBUTES_RE, FENCED_CODE_RE, VALUE_CONTINUATION_RE, isBoundaryBlockConstruct, isListItemLine } from './grammar';
import { HeaderScope } from './header-scope';
import { ListScope, keepsBlockAttributes } from './list-scope';

/** Asciidoctor's built-in defaults for the id-generation attributes. */
export const DEFAULT_ID_PREFIX = '_';
export const DEFAULT_ID_SEPARATOR = '_';

/** The underline chars of a two-line section title, by level (`=` is the document title). */
const SETEXT_UNDERLINES = '=-~^+';

/**
 * A title line Asciidoctor reads as something else first: a comment, an attribute entry, a block
 * attribute line or anchor, a preprocessor directive.
 */
const NOT_SETEXT_TITLE_RE = new RegExp(String.raw`^(?:\/\/|:!?[\p{L}\p{N}_][\p{L}\p{N}_-]*!?:(?:[ \t]|$)|` +
  String.raw`\[(?:|[\p{L}\p{N}_.#%{,"'].*|\[[\p{L}_:][\p{L}\p{N}_:.-]*(?:,.*)?\])\]$|(?:ifn?def|ifeval|endif|include)::)`, 'u');

/**
 * The level of a two-line (setext) section title, by Asciidoctor's rule: a title line that holds a
 * letter or digit and does not start with `.`, over a line of one repeated `=`, `-`, `~`, `^` or `+`
 * (levels 0 to 4) whose length is within one of the title's. Trailing whitespace is ignored, as
 * Asciidoctor strips it from every line. Position (a block boundary outside delimited blocks) is the
 * caller's to check.
 *
 * @param titleLine - The first line, without its newline.
 * @param underlineLine - The second line, without its newline.
 * @returns The level, or `null` when the two lines are no section title.
 */
export function setextTitleLevel(titleLine: string, underlineLine: string): number | null {
  const title = titleLine.trimEnd();
  const underline = underlineLine.trimEnd();
  if (title.startsWith('.') || !/[\p{L}\p{N}]/u.test(title) || NOT_SETEXT_TITLE_RE.test(title)) return null;
  const level = underline === '' ? -1 : SETEXT_UNDERLINES.indexOf(underline[0]);
  if (level < 0 || underline !== underline[0].repeat(underline.length)) return null;
  return Math.abs(title.length - underline.length) < 2 ? level : null;
}

/** A section title as written: on one line behind its marker, or over a line that underlines it. */
export interface SectionTitle {
  /** The title's level: 0 for the document title, 1 to 5 for a section. */
  level: number;
  /** The title text, without a marker. */
  text: string;
  /** Whether the next line underlines the title, which has no marker of its own then. */
  underlined: boolean;
}

/** An attribute line that makes the title below it a discrete heading, no section. */
export const DISCRETE_TITLE_RE = /^\[(?:discrete|float)(?=[\],.#%])[^\]]*\][ \t]*$/;

// A title behind its marker, AsciiDoc's `=` or Markdown's `#`. Group 2 starts at the first non-space, so it and the separator never compete for the same spaces.
const MARKED_TITLE_RE = /^(={1,6}|#{1,6})\s+(\S.*)$/;

/**
 * Read the section title a line starts, in any of the three forms Asciidoctor knows: `== Title`, `## Title`,
 * and a title over its underline. Position (a block boundary outside delimited blocks) is the caller's to check.
 *
 * @param line - The line, without its newline.
 * @param nextLine - The line below it, or `undefined` at the end of the document.
 * @returns The title, or `null` when the line starts none.
 */
export function sectionTitleAt(line: string, nextLine: string | undefined): SectionTitle | null {
  const marked = MARKED_TITLE_RE.exec(line);
  if (marked !== null) {
    const [, marker, written] = marked;
    // The marker may be repeated after the title (`== Title ==`).
    const text = written.trimEnd();
    const inner = text.endsWith(marker) ? text.slice(0, -marker.length) : '';
    const closed = /[ \t]$/.test(inner) && inner.trim() !== '';
    return { level: marker.length - 1, text: closed ? inner.trimEnd() : text, underlined: false };
  }
  const level = nextLine === undefined ? null : setextTitleLevel(line, nextLine);
  return level === null ? null : { level, text: line.trimEnd(), underlined: true };
}

/**
 * What a reader that decides no conditions takes a line for when it looks for titles: a marked title that a
 * single-line conditional holds (`ifdef::flag[== Title]`) counts, as one in a region does, whether or not the
 * condition holds. Other content may not be there, so it is left in its line and hides no title below it.
 *
 * @param line - One physical line of content.
 * @returns The text to read, and where it starts in the line.
 */
export function lineForTitles(line: string): { readonly text: string; readonly start: number } {
  const held = singleLineConditional(line);
  return held !== null && MARKED_TITLE_RE.test(held.text) ? held : { text: line, start: 0 };
}

/**
 * The genuine section titles of a document, by the offset where they start, inside the brackets for one that a
 * conditional holds: those at a block boundary rather than absorbed into a paragraph, so prose like
 * `text\n== Foo` is not mistaken for a section.
 *
 * @param content - The document text.
 * @returns The titles in document order, each with the length of its first line.
 */
export function realSectionTitles(content: string): Map<number, SectionTitle & { length: number }> {
  const titles = new Map<number, SectionTitle & { length: number }>();
  let cursor = 0;
  let openDelimiter: string | null = null;
  let inParagraph = false;
  let isDiscrete = false; // a `[discrete]` above makes the title a heading of its own, which an item may hold
  const list = new ListScope();
  const header = new HeaderScope();
  // Right under a document title Asciidoctor takes a title for the author, but under the title of a chapter that
  // an include moves down it is one. Nothing here tells the two apart, so it counts, except below an entry that
  // unsets or whose value goes on over lines.
  let isTitleAuthor = false;
  let isUnderline = false; // the line above is a title this one underlines
  let isValue = false; // the entry above goes on over this line
  const lines = content.split('\n');
  for (const [index, physical] of lines.entries()) {
    const { text: line, start: column } = lineForTitles(physical);
    const trimmed = line.trim();
    const start = cursor + column;
    cursor += physical.length + 1;
    if (isUnderline) {
      isUnderline = false;
      continue;
    }
    isValue &&= trimmed !== '';
    if (isValue) {
      isValue = VALUE_CONTINUATION_RE.test(line);
      continue;
    }
    if (openDelimiter !== null) {
      if (line.trimEnd() === openDelimiter) openDelimiter = null;
      continue;
    }
    if (trimmed === '') {
      inParagraph = false;
      list.read(line);
      header.readBlank();
      continue;
    }
    // A delimiter ends a paragraph as well.
    const isFence = DELIMITER_LINE_RE.test(line);
    if (isFence || FENCED_CODE_RE.test(line)) {
      openDelimiter = isFence ? line.trimEnd() : '```';
      inParagraph = false;
      isDiscrete = false;
      list.openBlock();
      header.readFence(openDelimiter);
      continue;
    }
    const isInItem = list.read(line);
    // An absorbed paragraph line starts no block, but block attributes end the paragraph.
    if (inParagraph && !BLOCK_ATTRIBUTES_RE.test(line)) continue;
    inParagraph = false;
    if (header.readRevision(line)) {
      // A revision names a number, a date or an attribute; other text goes on with a paragraph of a chapter.
      inParagraph = !/[\d{]/.test(line);
      continue;
    }
    if (DISCRETE_TITLE_RE.test(line)) {
      isDiscrete = true;
      continue;
    }
    const isItem = isListItemLine(line);
    const title = sectionTitleAt(line, lines[index + 1]);
    const isAuthor = isTitleAuthor && header.isAuthorNext();
    if (title !== null && !isAuthor && (!isInItem || (isDiscrete && !isItem))) {
      titles.set(start, { ...title, length: line.length });
      isUnderline = title.underlined;
      header.readTitle(title.level === 0 && !isDiscrete);
      list.passBlock();
      isDiscrete = false;
      continue;
    }
    if (!keepsBlockAttributes(line)) isDiscrete = false;
    if (isBoundaryBlockConstruct(line)) {
      isValue = line.startsWith(':') && VALUE_CONTINUATION_RE.test(line);
      if (header.isAuthorNext() && (isValue || line.startsWith(':!'))) isTitleAuthor = true;
    } else if (header.readText()) {
      continue;
    } else {
      inParagraph = true;
    }
    if (!isInItem) list.startBlock(line);
  }
  return titles;
}

/** Escapes a string for literal use inside a `RegExp`. */
function escapeRegExp(value: string): string {
  return value.replaceAll(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`);
}

/**
 * Auto-generate a section id from heading text (Asciidoctor-style), honouring the resolved
 * `idprefix` / `idseparator` in effect. The title is lower-cased and runs of non-alphanumeric
 * characters collapse to the separator, with leading/trailing separators stripped, then the prefix
 * is prepended. With the defaults (`_` / `_`) this yields the familiar `_my_section` slug.
 *
 * @param title - The heading's title text.
 * @param options - The resolved `idprefix` / `idseparator`; each defaults to `_`.
 * @returns The auto-generated section id.
 */
export function headingToId(title: string, options: { idprefix?: string; idseparator?: string } = {}): string {
  const idprefix = options.idprefix ?? DEFAULT_ID_PREFIX;
  const idseparator = options.idseparator ?? DEFAULT_ID_SEPARATOR;
  const slug = title.trim().toLowerCase().replaceAll(/[^a-z0-9]+/g, idseparator);
  // An empty separator removes invalid-char runs outright; otherwise strip leading/trailing separators.
  const body =
    idseparator === ''
      ? slug
      : slug.replaceAll(new RegExp(`^(?:${escapeRegExp(idseparator)})+|(?:${escapeRegExp(idseparator)})+$`, 'g'), '');
  return idprefix + body;
}
