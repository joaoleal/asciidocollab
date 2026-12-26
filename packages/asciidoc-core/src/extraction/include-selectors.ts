/**
 * Partial-include selectors: the `tags=`/`tag=` and `lines=` filters on an `include::[...]` directive.
 * Pure string parsing of the attribute list into ordered token/range lists. The single copy shared by
 * the server (`@asciidocollab/domain`) and the editor (`apps/web`).
 */
import { INCLUDE_TAGS_RE, INCLUDE_LINES_RE, SELECTOR_SEPARATOR_RE } from './grammar';

/**
 * Parse the tag filter from an include directive's attribute list (`tags=`/`tag=`). Tokens are
 * separated by `;` or `,`, may be quoted, and support negation (`!tag`) and the `*`/`**` wildcards.
 * Returns the ordered token list, or `null` when no tag selector is present (no filter).
 */
export function parseIncludeTags(attributes: string): string[] | null {
  const match = INCLUDE_TAGS_RE.exec(attributes);
  if (match === null) return null;
  const raw = match[1] ?? match[2] ?? match[3] ?? '';
  return raw
    .split(SELECTOR_SEPARATOR_RE)
    .map((token) => token.trim())
    .filter((token) => token.length > 0);
}

/**
 * Parse the line filter from an include directive's attribute list (`lines=`). Supports a single
 * line (`2` ⇒ `[2, 2]`), a closed range (`2..4` ⇒ `[2, 4]`), multiple ranges (`1;3..4` or `1,3..4`),
 * and an open-ended range (`5..-1` or `5..` ⇒ `[5, null]`). Returns the ordered ranges, or
 * `null` when no line selector is present (no filter).
 */
export function parseIncludeLines(attributes: string): Array<[number, number | null]> | null {
  const match = INCLUDE_LINES_RE.exec(attributes);
  if (match === null) return null;
  const raw = match[1] ?? match[2] ?? match[3] ?? '';
  const ranges: Array<[number, number | null]> = [];
  for (const token of raw.split(SELECTOR_SEPARATOR_RE)) {
    const trimmed = token.trim();
    if (trimmed === '') continue;
    const dots = trimmed.indexOf('..');
    if (dots === -1) {
      const single = Number.parseInt(trimmed, 10);
      if (!Number.isNaN(single)) ranges.push([single, single]);
      continue;
    }
    const start = Number.parseInt(trimmed.slice(0, dots), 10);
    if (Number.isNaN(start)) continue;
    const endRaw = trimmed.slice(dots + 2).trim();
    const end = Number.parseInt(endRaw, 10);
    // An open-ended range (`5..`, `5..-1`, or any negative end) reaches the end of file ⇒ null.
    ranges.push([start, endRaw === '' || Number.isNaN(end) || end < 0 ? null : end]);
  }
  return ranges;
}

/** A line of an included file and its 1-based number there. */
export interface NumberedLine {
  /** Without its line break. */
  readonly text: string;
  /** Counted from 1. */
  readonly number: number;
}

/** The names of files Asciidoctor's preprocessor reads directives in, in the case it expects. */
const DIRECTIVE_FILE_RE = /\.(?:adoc|asciidoc|asc|ad|txt)$/;

/**
 * Whether Asciidoctor reads the include and conditional directives of an included file. In any other
 * file, such as source code, a line that looks like one is text.
 *
 * @param path - The file's path or the include target that names it.
 * @returns True for an AsciiDoc or `.txt` file.
 */
export function holdsDirectives(path: string): boolean {
  return DIRECTIVE_FILE_RE.test(path);
}

/**
 * Tells whether a file is a document itself, and not a sample of code or text.
 *
 * @param path - The file's path or the include target that names it.
 * @returns False for a `.txt` file, although its directives count.
 */
export function isAsciiDocument(path: string): boolean {
  return holdsDirectives(path) && !path.endsWith('.txt');
}

/** How deep includes may nest. */
export const MAX_INCLUDE_DEPTH = 64;

/**
 * A GLOBAL ceiling on the total number of include expansions across the whole assembly. The per-chain
 * cycle guard only stops a file from including itself transitively; it does NOT stop the same file
 * being re-included along many distinct paths (a diamond / doubling fan-out), which is exponential in
 * depth and can OOM/pin the worker on attacker-authored content. This budget bounds total work — and
 * therefore total assembled output — regardless of include-graph shape (client-DoS guard). It is
 * generous enough for legitimate multi-file books (thousands of includes) while capping pathological
 * fan-out; once spent, every further include is gated off with the `limit` reason.
 */
export const MAX_INCLUDE_EXPANSIONS = 10_000;

/**
 * A ceiling on the characters all the includes of one assembly take between them. The expansion limit
 * bounds how many includes are expanded, not how large they are: a few thousand expansions of a large
 * file would build a string of gigabytes, on the main thread for the PDF diagram pre-pass. Ample for any
 * real book (16 Mi characters); once spent, every further include is gated off with the `limit` reason.
 */
export const MAX_INCLUDED_CHARACTERS = 16 * 1024 * 1024;

// A tag marker, `tag::NAME[]` or `end::NAME[]`, which Asciidoctor finds anywhere on a line, whatever comment
// it is written in, before a space or the end of the line, which a line
// separator is as well, but not before a tab. Captures the kind (`tag`/`end`) and the region
// NAME. The marker lines themselves are EXCLUDED from a tag-filtered slice.
export const TAG_MARKER_RE = /\b(tag|end)::((?:(?!tag::|end::)[^\s[\]])+)\[\](?=[ \r\u{2028}\u{2029}]|$)/u;

/**
 * Select the lines of `source` chosen by `selectors`, excluding the `tag::`/`end::` marker lines
 * themselves. This reproduces Asciidoctor's tag-filtering algorithm, including the wildcard
 * semantics that distinguish `*` from `**`:
 *  - a bare `name` selects that region; `!name` deselects it.
 *  - `*` selects any TAGGED region but NOT lines outside a region; `**` selects ALL lines (tagged AND
 *    untagged). `**` is applied first regardless of where it appears, then `*` refines tagged lines.
 *  - `!*` selects only untagged content (it implies `**;!*`); `!**` deselects everything. Behind another
 *    selector `!*` says nothing about untagged lines, which then stay out.
 *  - when only exclusions are given, every other line is selected by default.
 * A non-matching selector simply yields no lines (graceful empty slice).
 *
 * @param lines - The lines of the included file.
 * @param selectors - The names, in the order they are given.
 * @returns The lines that are asked for.
 */
export function selectTaggedLines(lines: readonly NumberedLine[], selectors: readonly string[]): NumberedLine[] {
  // Parse selectors into name→include directives (last write wins); `!name` ⇒ false.
  const directives = new Map<string, boolean>();
  for (const token of selectors) {
    if (token === '' || token === '!') continue;
    if (token.startsWith('!')) directives.set(token.slice(1), false);
    else directives.set(token, true);
  }

  // Resolve the base selection (for lines outside any kept region) and the `wildcard` applied to a
  // tag that is not explicitly named — mirroring Asciidoctor's `**`-then-`*` precedence.
  let select: boolean;
  let baseSelect: boolean;
  let wildcard: boolean | undefined;
  if (directives.has('**')) {
    select = baseSelect = directives.get('**')!;
    directives.delete('**');
    if (directives.has('*')) {
      wildcard = directives.get('*');
      directives.delete('*');
    } else if (!select && directives.values().next().value === false) {
      wildcard = true;
    }
  } else if (directives.has('*')) {
    const isFirst = directives.keys().next().value === '*';
    wildcard = directives.get('*');
    directives.delete('*');
    select = baseSelect = isFirst && !wildcard;
  } else {
    // No wildcard: select everything by default only when every directive is an exclusion.
    select = baseSelect = ![...directives.values()].includes(true);
  }

  // Stack of [tagName, selectWhileOpen]; restoring on `end::` reproduces include-scoped nesting.
  const stack: Array<[string, boolean]> = [];
  let activeTag: string | null = null;
  const kept: NumberedLine[] = [];
  for (const line of lines) {
    const marker = TAG_MARKER_RE.exec(line.text);
    if (marker !== null) {
      const name = marker[2];
      if (marker[1] === 'tag') {
        if (directives.has(name)) {
          select = directives.get(name)!;
          stack.push([(activeTag = name), select]);
        } else if (wildcard !== undefined) {
          // A nested unlisted tag inside an already-deselected region stays deselected.
          select = activeTag !== null && !select ? false : wildcard;
          stack.push([(activeTag = name), select]);
        }
        // else: unlisted tag with no wildcard — not tracked; `select` is unchanged.
      } else if (name === activeTag) {
        stack.pop();
        [activeTag, select] = stack.at(-1) ?? [null, baseSelect];
      } else if (directives.has(name)) {
        // The region ends inside another one, which goes on and must not lead back to it.
        const open = stack.findLastIndex(([tag]) => tag === name);
        if (open !== -1) stack.splice(open, 1);
      }
      // Marker lines are never emitted.
      continue;
    }
    if (select) kept.push(line);
  }
  return kept;
}

/**
 * Select the 1-based line ranges of `source` chosen by `ranges`, preserving original line order. A
 * `[start, null]` range is open-ended (to EOF). Out-of-range bounds simply contribute nothing, so an
 * entirely out-of-range selection yields an empty slice (graceful).
 */
function selectLineRanges(lines: readonly NumberedLine[], ranges: ReadonlyArray<readonly [number, number | null]>): NumberedLine[] {
  return lines.filter(({ number }) => ranges.some(([start, end]) => number >= start && (end === null || number <= end)));
}

/**
 * The part of an included file its include directive takes: the `lines=` ranges first, then the
 * `tags=` regions. Asciidoctor applies one filter per directive; applying both in a fixed order keeps
 * the single-filter case exact.
 *
 * @param source - The included file's full text.
 * @param attributes - The include directive's attribute list.
 * @returns The selected lines, or the whole text when the directive has no filter.
 */
export function selectIncludedLines(source: string, attributes: string): string {
  return selectIncludedPart(source, attributes).text;
}

/** The lines an include takes of a file, with where each of them stands in that file. */
export interface IncludedPart {
  /** The selected lines, joined. */
  readonly text: string;
  /**
   * The 1-based line in the file of each line of {@link IncludedPart.text}; undefined when the part is
   * the whole file, whose line `i` (0-based) is line `i + 1`.
   */
  readonly lineNumbers: readonly number[] | undefined;
}

/**
 * {@link selectIncludedLines}, keeping each selected line's number in the file, so a location in the
 * part can be traced back to the file.
 *
 * @param source - The included file's full text.
 * @param attributes - The include directive's attribute list.
 * @returns The selected text and the file line of each of its lines; the file as it is, with no line
 *   numbers, when the include selects no lines or tags.
 */
export function selectIncludedPart(source: string, attributes: string): IncludedPart {
  const ranges = parseIncludeLines(attributes);
  const tags = parseIncludeTags(attributes);
  if (ranges === null && tags === null) return { text: source, lineNumbers: undefined };
  let lines: NumberedLine[] = source.split('\n').map((text, index) => ({ text, number: index + 1 }));
  if (ranges !== null) lines = selectLineRanges(lines, ranges);
  if (tags !== null) lines = selectTaggedLines(lines, tags);
  return { text: lines.map((line) => line.text).join('\n'), lineNumbers: lines.map((line) => line.number) };
}
