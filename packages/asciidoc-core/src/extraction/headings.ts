/**
 * Section-heading detection and auto-id generation. `realHeadingOffsets` locates the `={1,6}` lines
 * that are genuine section titles (at a block boundary, not absorbed into a paragraph);
 * `headingToId` slugifies a title into its Asciidoctor auto-id honouring `idprefix`/`idseparator`.
 * The single authority for both — the symbol extractor and completions reuse it rather than
 * re-deriving headings/ids. The single copy shared by the server (@asciidocollab/domain) and the editor (apps/web).
 */
import { DELIMITER_LINE_RE, BOUNDARY_CONSTRUCT_RE, BLOCK_ATTRIBUTES_RE, isListItemLine } from './grammar';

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

/**
 * Offsets (line starts) of the `={1,6} text` lines that are genuine section titles — those at a
 * block boundary rather than absorbed into a paragraph. Filters the raw heading matches in
 * `extractSymbols` so prose like `text\n== Foo` is not mistaken for a section.
 */
export function realHeadingOffsets(content: string): Set<number> {
  const offsets = new Set<number>();
  let cursor = 0;
  let openDelimiter: string | null = null;
  let inParagraph = false;
  let inItem = false; // a list item's text takes in the attribute line under it
  for (const line of content.split('\n')) {
    const trimmed = line.trim();
    const start = cursor;
    cursor += line.length + 1;
    if (openDelimiter !== null) {
      if (trimmed === openDelimiter) openDelimiter = null;
      continue;
    }
    if (trimmed === '') {
      inParagraph = false;
      continue;
    }
    if (inParagraph) {
      // An absorbed paragraph line starts no block, but block attributes end the paragraph.
      if (!inItem && BLOCK_ATTRIBUTES_RE.test(line)) inParagraph = false;
      continue;
    }
    if (DELIMITER_LINE_RE.test(trimmed)) {
      openDelimiter = trimmed;
      continue;
    }
    if (/^={1,6}\s+\S/.test(line)) {
      offsets.add(start);
      continue;
    }
    if (!BOUNDARY_CONSTRUCT_RE.test(trimmed)) {
      inParagraph = true;
      inItem = isListItemLine(line);
    }
  }
  return offsets;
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
