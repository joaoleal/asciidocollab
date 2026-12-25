/**
 * Effective AsciiDoc heading-level rule.
 *
 * The displayed level of a heading is its raw marker level shifted by the `:leveloffset:` in effect
 * at that point in the document, plus any offset inherited from an ancestor include (see
 * {@link inheritedLevelOffset}). A heading whose effective level exceeds {@link MAX_HEADING_LEVEL}
 * is not a heading; a `[discrete]`/`[float]` heading is styled as a heading but excluded
 * from the outline / section folding.
 *
 * This is editor *presentation* logic (how heading lines are styled): it lives in the web layer
 * alongside the CodeMirror decorations that consume it, and is intentionally NOT in
 * `@asciidocollab/shared` (DTOs only) nor in the domain (the frontend must not depend on the domain).
 * The domain owns the separate, server-side structural rules it needs for refactoring.
 */

import {
  hasIncludeLevelOffsetOption,
  includedLines,
  applyLevelOffsetEntry,
  applyLineAttributes,
  flatGatingScope,
  includeAsRead,
  lineAsRead,
  tracePersistedLevelOffset,
  LEVELOFFSET_ENTRY_RE,
  DELIMITER_LINE_RE,
  VERBATIM_FENCE_RE,
  BLOCK_ATTRIBUTES_RE,
  FENCED_CODE_RE,
  VALUE_CONTINUATION_RE,
  isListItemLine,
  isTermLine,
  DISCRETE_TITLE_RE,
  keepsBlockAttributes,
  LineScope,
  ListScope,
  sectionTitleAt,
} from '@asciidocollab/asciidoc-core';
import { ConditionalRegionStack } from '../asciidoc/conditional-regions';

/** A line that may open a conditional region: whether the walk must track regions at all. */
const CONDITIONAL_REGION_RE = /^[ \t]*if(?:n?def|eval)::/m;

/** AsciiDoc section levels run 0 (`=`, doc title) … 5 (`======`). */
export const MAX_HEADING_LEVEL = 5;

/** The computed level/state of a single heading line. */
export interface HeadingLevelInfo {
  /** 1-based line number. */
  line: number;
  /** Document offset of the line start. */
  from: number;
  /** Raw section level from the marker count (`==` → 1). */
  rawLevel: number;
  /** Raw + active `:leveloffset:` (+ inherited offset). */
  effectiveLevel: number;
  /** `[discrete]`/`[float]` heading — styled but excluded from outline/fold. */
  discrete: boolean;
  /** Effective level exceeds {@link MAX_HEADING_LEVEL} ⇒ not a heading. */
  beyondMax: boolean;
  /** Set on a two-line title: the line below it underlines it, and it has no marker of its own. */
  underlined?: true;
}

/**
 * The title text of a heading line, without its `=` or `#` marker or the one repeated after it.
 *
 * @param line - The heading's first line.
 * @param info - The heading, as {@link computeHeadingLevels} reports it.
 * @returns The text; the whole line for a two-line title.
 */
export function headingTitle(line: string, info: Pick<HeadingLevelInfo, 'underlined'>): string {
  return (info.underlined ? undefined : sectionTitleAt(line, undefined)?.text) ?? line;
}

/** A parsed `:leveloffset:` operation. */
export type LevelOffsetOp =
  | {
      /** Absolute set: `:leveloffset: N`. */
      kind: 'set';
      /** The absolute offset value. */
      value: number;
    }
  | {
      /** Relative shift: `:leveloffset: +N` / `-N`. */
      kind: 'relative';
      /** The signed delta to apply to the current offset. */
      delta: number;
    }
  | {
      /** Reset to the inherited base: `:leveloffset!:` or empty. */
      kind: 'unset';
    };

// Single-line block constructs that sit AT a block boundary: an attribute entry, a
// block-attribute / anchor line (`[.lead]`, `[#id]`, `[[id]]`), a block title (`.Title`),
// a comment line (`//`), or a block macro (`image::x[]`). Like a blank line or a closing
// delimiter — and UNLIKE plain prose — they do not open a paragraph, so a heading glued
// directly beneath one (no blank line) is still a heading. Verified against Asciidoctor and
// the Lezer grammar; see {@link computeHeadingLevels} for the paragraph-absorption rule.
const ATTR_ENTRY_LINE_RE = /^:!?[\p{L}\p{N}_][\p{L}\p{N}_-]*!?:/u;
const BLOCK_ATTR_LINE_RE = /^\[.+\]$/;
const BLOCK_TITLE_RE = /^\.[^\s.[]/;
const COMMENT_LINE_RE = /^\/\//;
const BLOCK_MACRO_RE = /^[A-Za-z0-9_-]+::\S/;
/** A directive, which Asciidoctor takes out before it reads the lines of a document header. */
const DIRECTIVE_RE = /^(?:ifn?def|ifeval|endif|include)::/;
/** The fence of a comment block, which a document header may hold. */
const COMMENT_FENCE_RE = /^\/{4,}$/;

/** An attribute line that names no style: below one that does, a title is a section's, not the document's. */
const UNSTYLED_ATTRIBUTES_RE = /^\[[[.#%]/;

/** Where a line stands to the document header: above the title, where the author or then the revision is told, or past both. */
type HeaderPlace = 'aboveTitle' | 'author' | 'revision' | 'over';

/** Whether the next line of a document header is still to come below a line: an entry, a comment or a directive. */
function passesHeader(line: string): boolean {
  return ATTR_ENTRY_LINE_RE.test(line) || COMMENT_LINE_RE.test(line) || DIRECTIVE_RE.test(line);
}

/** Whether an attribute entry counts right under a line of a paragraph: a term with its text, in a list. */
function endsBeforeEntry(line: string, list: ListScope): boolean {
  return list.isOpen() && isTermLine(line) && !/[:;][ \t]*$/.test(line);
}

/**
 * Whether a line, evaluated at a block boundary, is a single-line block construct (not a
 * paragraph). Such a line keeps the next line at a boundary, so a heading immediately
 * below it (no blank line) is still recognised as a heading — matching Asciidoctor and the
 * editor's Lezer grammar.
 */
export function isBoundaryBlockConstruct(trimmedLine: string): boolean {
  return (
    ATTR_ENTRY_LINE_RE.test(trimmedLine) ||
    BLOCK_ATTR_LINE_RE.test(trimmedLine) ||
    BLOCK_TITLE_RE.test(trimmedLine) ||
    COMMENT_LINE_RE.test(trimmedLine) ||
    BLOCK_MACRO_RE.test(trimmedLine)
  );
}

/**
 * Parse a `:leveloffset:` attribute value into an operation, or `null` if not a leveloffset entry.
 * Detection uses the SHARED grammar regex ({@link LEVELOFFSET_ENTRY_RE}) — the same one
 * `applyLevelOffsetEntry` applies with — so the editor's "is this a leveloffset line" decision can
 * never drift from the shared offset authority. Group 1 = prefix `!`, 2 = suffix `!`, 3 = the value.
 */
export function parseLevelOffset(line: string): LevelOffsetOp | null {
  const match = LEVELOFFSET_ENTRY_RE.exec(line);
  if (!match) return null;
  const bang = match[1] === '!' || match[2] === '!';
  const raw = match[3];
  if (bang || raw === '') return { kind: 'unset' };
  if (raw.startsWith('+') || raw.startsWith('-')) {
    const delta = Number.parseInt(raw, 10);
    return Number.isNaN(delta) ? { kind: 'unset' } : { kind: 'relative', delta };
  }
  const value = Number.parseInt(raw, 10);
  return Number.isNaN(value) ? { kind: 'unset' } : { kind: 'set', value };
}

/**
 * Capability bag for resolving include directives during heading-level computation.
 * When provided, `computeHeadingLevels` traces attribute-form `:leveloffset:` changes
 * that persist from included files into the current file's running offset.
 */
export interface IncludeResolutionContext {
  /** File ID of the document being processed (used as the `from` for include resolution). */
  fileId: string;
  /**
   * Returns the content of a file by ID, or null when unavailable.
   *
   * @param fileId - The file whose content to retrieve.
   * @returns The file text, or null when unavailable.
   */
  getContent: (fileId: string) => string | null;
  /**
   * Resolves an include target relative to `fromFileId` to a file ID, or null.
   *
   * @param fromFileId - The file from which the include target is resolved.
   * @param target - The include target path (relative to `fromFileId`).
   * @returns The resolved file ID, or null when the target cannot be resolved.
   */
  resolveInclude: (fromFileId: string, target: string) => string | null;
  /**
   * Attribute state for conditional GATING of includes: the render intrinsics plus the open file's
   * inherited attributes (what is in scope but not written in the open file's own source). Seeding it
   * makes the editor gate an `ifdef`/`ifeval`-wrapped include exactly as the preview does, so their
   * effective heading levels never diverge (R2). The walk overlays the open file's own document-order
   * attribute entries on top. `leveloffset` is engine-reserved and never read from here. Default ∅.
   */
  seedAttributes?: ReadonlyMap<string, string>;
}

/**
 * Compute effective heading levels for an AsciiDoc document. `inheritedOffset` is the offset
 * accumulated from ancestor files in the include path (0 when the file is the tree root, or when
 * no main file supplies it).
 *
 * A title line (`==`, Markdown's `##`, or text over its underline) is only a heading at a block boundary. Plain prose opens a paragraph that absorbs
 * every following non-blank line until a blank line, so `prose\n== Foo` is paragraph text — NOT a
 * heading — and must not be folded or styled as one. A blank line, a closing delimited block, or a
 * single-line block construct ({@link isBoundaryBlockConstruct}) keeps the next line at a boundary, and so do
 * the author and revision lines under the document title. An include in a paragraph may end it.
 * This mirrors the editor's Lezer grammar (and Asciidoctor), so folding / font-size styling never
 * diverge from the syntax highlight.
 *
 * @param documentText - The file's full text.
 * @param inheritedOffset - The offset inherited from include ancestors (default 0).
 * @param includeContext - Optional context for tracing include-induced leveloffset changes.
 * @param regionSeed - Without an include context, the attributes that decide conditional regions (what
 *   a caller already decides them with); a region they close sets nothing. Without either, every region
 *   counts, as nothing says which the render keeps.
 * @returns One {@link HeadingLevelInfo} per heading line, in document order.
 */
export function computeHeadingLevels(
  documentText: string,
  inheritedOffset = 0,
  includeContext?: IncludeResolutionContext,
  regionSeed?: ReadonlyMap<string, string>,
): HeadingLevelInfo[] {
  const result: HeadingLevelInfo[] = [];
  const lines = documentText.split('\n');
  let offset = inheritedOffset;
  let cursor = 0; // document offset of the current line start
  // Two independent block states mirror the shared engine's `verbatimRanges` model. A VERBATIM fence
  // (listing/literal/passthrough/comment — {@link VERBATIM_FENCE_RE}) makes its body literal text and is
  // recognised ANYWHERE, even nested inside a structural block, so a code sample inside an example block
  // is not mistaken for real directives. A STRUCTURAL block (example/open/sidebar/quote/table) suppresses
  // only HEADING recognition — the preprocessor still folds attribute entries, evaluates conditionals,
  // and expands includes inside it (a `:leveloffset:` set inside persists after the block), matching the
  // preview render. `openVerbatim`/`openStructural` hold the open delimiter line (closed by an identical
  // line); a verbatim fence takes precedence, and the structural state is remembered across a nested
  // verbatim region.
  let openVerbatim: string | null = null;
  let openStructural: string | null = null;
  let pendingDiscrete = false;
  let list = new ListScope(); // no section title stands in a list item
  let isContinued = false; // this line belongs to the one above: it underlines a title or goes on with an entry's value
  let inParagraph = false; // inside an open paragraph that absorbs following lines until a blank
  let isUnderTermText = false; // the paragraph's last line is a term with its text, right under which an entry counts
  let header: HeaderPlace = 'aboveTitle';
  // The include PATH cycle guard (seeded with the open file) and the global fan-out budget are SHARED
  // across every top-level tracePersistedLevelOffset call so an attribute an earlier include set gates a
  // later sibling, a transitive self-include is blocked, and total work stays bounded — while a file
  // re-reached along a different sibling/diamond path is still expanded AGAIN (per occurrence, as the
  // preview assembler does), so a persisting `:leveloffset:` accumulates once per include (matching
  // Asciidoctor) instead of being deduped to a single contribution.
  const includeStack = includeContext ? new Set([includeContext.fileId]) : new Set<string>();
  const includeBudget = { expansions: 0 };
  // Attribute/conditional gating state is only needed to resolve include-induced offset changes, so it
  // is maintained ONLY when the file actually contains an `include::` directive — a file with none has
  // no consumer for it, and skipping the per-line work keeps the common (include-free) case cheap on
  // the decoration hot path. Live document-order attribute state for conditional gating — seeded with
  // the render intrinsics + the open file's inherited attributes (so an intrinsic-/inherited-guarded
  // include gates exactly as the preview renders it, R2) and updated with the open file's own entries
  // as the walk descends. The SAME map is threaded into tracePersistedLevelOffset so an attribute an
  // included file sets gates a later sibling include. `leveloffset` is retained here for gating (as in
  // the shared engine) but the offset is resolved separately, never read from this map.
  // A conditional region needs the same state, so a `:leveloffset:` or an attribute the render skips
  // with its region moves nothing here either — when something says how the render decides regions.
  const seed = includeContext === undefined ? regionSeed : includeContext.seedAttributes;
  const decidesRegions = includeContext !== undefined || regionSeed !== undefined;
  const trackGating = (includeContext !== undefined && documentText.includes('include::'))
    || (decidesRegions && CONDITIONAL_REGION_RE.test(documentText));
  const attributes: Map<string, string> | null = trackGating ? new Map(seed) : null;
  // Where each line stands: an attribute entry in a comment block or in the middle of a paragraph is text.
  const lineScope = trackGating || documentText.includes('leveloffset') ? new LineScope() : null;
  // Gates include expansion, evaluated against the real `attributes` so gating matches the preview.
  const tracingConditionals = trackGating ? new ConditionalRegionStack() : null;
  // What its conditions read: `attributes`, with the doctype flags following the doctype in effect.
  const conditionScope = attributes ? flatGatingScope(attributes) : null;
  // Puts back what stands above the region the render skips, while the walk is in one.
  let leaveSkippedRegion: (() => void) | null = null;

  for (const [index, line] of lines.entries()) {
    const trimmed = line.trim();
    // Preprocessor: track conditional regions against the real attribute state, before any block, so also in
    // a listing, though not in a comment block. An `ifdef::x[]` opener is evaluated against attributes
    // established ABOVE it.
    if (attributes && tracingConditionals && lineScope?.readsDirectives()) {
      const wasActive = tracingConditionals.isActive();
      const isDirective = tracingConditionals.applyLine(line, conditionScope ?? attributes) !== null;
      const isActive = tracingConditionals.isActive();
      if (isDirective) lineScope.follow(isActive);
      if (wasActive && !isActive) {
        // The titles of a skipped region are leveled as if the render read them, but the lines below it go on
        // from what stands above it: a fence in the region is none there.
        const above = { openVerbatim, openStructural, pendingDiscrete, list: list.copy(), inParagraph, isUnderTermText, header, isContinued };
        leaveSkippedRegion = () => ({ openVerbatim, openStructural, pendingDiscrete, list, inParagraph, isUnderTermText, header, isContinued } = above);
      } else if (!wasActive && isActive) {
        leaveSkippedRegion?.();
        leaveSkippedRegion = null;
      }
      if (isDirective && (wasActive !== isActive || openVerbatim !== null)) {
        lineScope.read(line);
        cursor += line.length + 1;
        continue;
      }
    }
    const isPartOfAbove: boolean = isContinued && trimmed !== '';
    isContinued = isPartOfAbove && VALUE_CONTINUATION_RE.test(line);
    if (isPartOfAbove) {
      lineScope?.read(line);
      cursor += line.length + 1;
      continue;
    }
    // The content of a conditional on one line counts in its place, when its condition holds.
    const content = attributes && lineScope?.isInComment() !== true ? lineAsRead(line, conditionScope ?? attributes) : line;
    const isActive = tracingConditionals?.isActive() !== false;
    const standing = lineScope?.read(line, attributes !== null && isActive && content !== null);
    const place = standing?.place ?? 'unknown';
    // What moves headings is text in an open paragraph, whatever stands between, but for one place.
    const levelPlace = inParagraph && !isUnderTermText ? 'text' : place;
    // A comment line, or one in an open block styled as a comment; the other verbatim blocks are followed below.
    const isComment = trimmed.startsWith('//') || (openStructural === '--' && standing?.isLiteral === true);
    const read = content ?? line;

    // Verbatim block takes precedence: while a verbatim fence is open, EVERY line is literal text (no
    // heading, attribute, or include processing) until the matching close fence — even
    // `--`/`====` structural delimiters inside it are just sample text. Mirrors the shared engine, whose
    // `verbatimRanges` excludes these ranges wholesale.
    if (openVerbatim !== null) {
      const fence = read.trimEnd();
      // The fence of the block around it ends the verbatim one too, as Asciidoctor reads that block's lines first.
      if (fence === openVerbatim || fence === openStructural) openVerbatim = null;
      if (fence === openStructural) {
        openStructural = null;
        lineScope?.endBlock(fence);
      }
      cursor += line.length + 1;
      continue;
    }

    // Close the enclosing structural block on its matching delimiter.
    if (openStructural !== null && read.trimEnd() === openStructural) {
      openStructural = null;
      cursor += line.length + 1;
      continue;
    }
    const inStructuralBody = openStructural !== null;

    // Fold this line's own attribute effects in document order so a later include/conditional sees them. It
    // DOES run inside a structural block (example/open/sidebar/quote/table), which the preview also processes.
    if (attributes && content !== null && isActive && !isComment) {
      applyLineAttributes(content, attributes, place === 'text');
    }

    if (trimmed === '') {
      // A blank line ends a top-level paragraph; inside a structural block it only separates block
      // content and must not touch the document-level paragraph state.
      if (!inStructuralBody) {
        inParagraph = false;
        list.read(line);
        if (header !== 'aboveTitle') header = 'over';
      }
      cursor += line.length + 1;
      continue;
    }

    // Open a delimited block. A VERBATIM fence opens a literal region even nested inside a structural
    // block (its body is skipped by the guard above). A STRUCTURAL delimiter opens a heading-suppressing
    // block, tracked one level deep (the walk does not model structural nesting); a structural delimiter
    // already inside a structural body falls through as block content.
    // Either ends the paragraph above it.
    const fence = FENCED_CODE_RE.test(read) ? '```' : read.trimEnd();
    if (fence === '```' || DELIMITER_LINE_RE.test(fence)) {
      if (!COMMENT_FENCE_RE.test(fence)) header = 'over';
      if (fence === '```' || VERBATIM_FENCE_RE.test(fence)) {
        openVerbatim = fence;
        if (!inStructuralBody) {
          inParagraph = false;
          list.openBlock();
        }
        pendingDiscrete = false;
        cursor += line.length + 1;
        continue;
      }
      if (!inStructuralBody) {
        openStructural = fence;
        inParagraph = false;
        pendingDiscrete = false;
        list.openBlock();
        cursor += line.length + 1;
        continue;
      }
    }

    // Inside a paragraph every non-blank line is absorbed (even one shaped like a heading), so it can start no block construct — exactly as the grammar / Asciidoctor parse it.
    // Paragraph absorption is a top-level flow rule; it does not apply inside a structural block body.
    // Block attributes end it, though.
    const isInItem = !inStructuralBody && list.read(line);
    if (!inStructuralBody && inParagraph && BLOCK_ATTRIBUTES_RE.test(line)) inParagraph = false;

    // Within-file attribute-form `:leveloffset:` shifts the running offset via the shared primitive
    // (relative `+N`/`-N` cumulative, absolute `N`, unset back to the inherited base) — the single
    // offset authority, so the editor and the preview resolve it identically. `parseLevelOffset` only
    // detects a `:leveloffset:` line here; the value application flows through `applyLevelOffsetEntry`.
    // Runs inside a structural block too (a `:leveloffset:` set there persists after the block), and under a
    // paragraph where an entry may end it.
    if (content !== null && parseLevelOffset(content) !== null) {
      if (levelPlace !== 'text' && !isComment && isActive) offset = applyLevelOffsetEntry(content, offset, inheritedOffset);
      cursor += line.length + 1;
      continue;
    }

    if (includeContext && attributes && !isComment) {
      const includeMatch = includeAsRead(line, content);
      if (includeMatch) {
        const attributeList = includeMatch[2] ?? '';
        if (isActive) {
          const childId = includeContext.resolveInclude(includeContext.fileId, includeMatch[1].trim());
          if (childId) {
            // Walk the child subtree exactly as the shared engine does: fold its attribute definitions
            // into the gating map (so a later conditional include gates identically to the preview) and
            // trace its final offset from the include point (this include's `leveloffset=` OPTION plus
            // the current offset). The OPTION form scopes only the OFFSET (restored after the include),
            // so its returned offset is discarded; the attribute form persists, so it is adopted. Either
            // way the child's attributes persist (the option scopes the offset, not other attributes).
            const included = includedLines(levelPlace, attributeList);
            const end = tracePersistedLevelOffset({
              fileId: childId,
              baseOffset: offset + included.offset,
              readContent: includeContext.getContent,
              resolveInclude: includeContext.resolveInclude,
              attributes,
              stack: includeStack,
              budget: includeBudget,
              start: included.start,
              attributeList,
            });
            if (!hasIncludeLevelOffsetOption(attributeList)) offset = end.offset;
            lineScope?.readIncluded(end.place);
            isUnderTermText = false;
            // Under the title, where nothing is certain, only a blank line or a block tells of a new start.
            if (header !== 'aboveTitle' && end.place === 'start') header = 'over';
            // The blank line that ended the paragraph is among the lines the include brings.
            if (!inStructuralBody && inParagraph && end.place === 'start') {
              inParagraph = false;
              list.read('');
            }
          }
        }
        pendingDiscrete = false;
        list.passBlock();
        cursor += line.length + 1;
        continue;
      }
    }

    // Heading, discrete markers, and paragraph opening are top-level section structure — a structural
    // block body contains block content, never a document section, so none of it is recognised there.
    if (inStructuralBody) {
      cursor += line.length + 1;
      continue;
    }

    // An open paragraph takes in the rest. Only right under a term does an entry count.
    if (inParagraph) {
      if (!isBoundaryBlockConstruct(trimmed)) isUnderTermText = endsBeforeEntry(line, list);
      cursor += line.length + 1;
      continue;
    }

    if (header !== 'over' && isBoundaryBlockConstruct(trimmed)) {
      const leadsToTitle = header === 'aboveTitle' && UNSTYLED_ATTRIBUTES_RE.test(line);
      if (!passesHeader(line) && !leadsToTitle) header = 'over';
    } else if (header === 'revision') {
      // Asciidoctor reads whatever stands under the author as the revision, a title too.
      header = 'over';
      cursor += line.length + 1;
      continue;
    }

    if (DISCRETE_TITLE_RE.test(line)) {
      pendingDiscrete = true;
      cursor += line.length + 1;
      continue;
    }

    const isItem = isListItemLine(line);
    const heading = sectionTitleAt(line, lines[index + 1]);
    if (heading !== null && (!isInItem || (pendingDiscrete && !isItem))) {
      const rawLevel = heading.level;
      const effectiveLevel = rawLevel + offset;
      result.push({
        line: index + 1,
        from: cursor,
        rawLevel,
        effectiveLevel,
        discrete: pendingDiscrete,
        beyondMax: effectiveLevel > MAX_HEADING_LEVEL || effectiveLevel < 0,
        ...(heading.underlined ? { underlined: true } : {}),
      });
      isContinued = heading.underlined;
      header = header === 'aboveTitle' && effectiveLevel === 0 && !pendingDiscrete ? 'author' : 'over';
      list.passBlock();
      pendingDiscrete = false;
      cursor += line.length + 1;
      continue;
    }

    // A non-blank line that began no block construct opens a paragraph (so a heading glued
    // below it is absorbed) — unless it is itself a single-line block construct, which leaves
    // the next line at a boundary where a heading is still recognised.
    if (!keepsBlockAttributes(line)) pendingDiscrete = false;
    if (isBoundaryBlockConstruct(trimmed)) {
      isContinued = ATTR_ENTRY_LINE_RE.test(line) && VALUE_CONTINUATION_RE.test(line);
      if (!isInItem) list.startBlock(line);
    } else if (header === 'author') {
      header = 'revision';
    } else {
      header = 'over';
      if (!isInItem) list.startBlock(line);
      inParagraph = true;
      isUnderTermText = endsBeforeEntry(line, list);
    }
    cursor += line.length + 1;
  }

  return result;
}
