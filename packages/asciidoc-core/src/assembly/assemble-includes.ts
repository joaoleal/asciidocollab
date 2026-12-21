import { setextTitleLevel } from '../extraction/headings';
import { substitutePathAttributes } from '../attribute-substitution';
import { readsAsUri } from '../uri-target';
import {
  parseIncludeLevelOffset,
  hasIncludeLevelOffsetOption,
  parseIncludeTags,
  parseIncludeLines,
  applyLineAttributes,
  applyLevelOffsetEntry,
} from '../extraction';
import {
  ConditionalRegionStack,
  parseConditional,
  evaluateConditional,
  INCLUDE_LINE_RE,
} from '../conditional-regions';

/**
 * Environment-agnostic AsciiDoc include-assembly primitive.
 *
 * Pre-expands `include::target[]` directives into a single document before it reaches a renderer, so a
 * consumer can render the configured main document with its includes inlined. This is the SINGLE source
 * of truth for include semantics (tags/lines/leveloffset filters, conditional include-gating, cycle and
 * fan-out guards) shared by every rendering path, so those paths can never drift.
 *
 * It performs NO I/O and hard-codes NO path policy: file reads and the sandbox path-resolution boundary
 * are supplied by the caller through {@link AssembleIncludesDependencies}. EVERY target is routed
 * through the injected {@link SandboxPathResolver}: parent-traversal (`..`), absolute, remote
 * (`http(s)://`), percent-encoded, and otherwise out-of-project targets are rejected and never read —
 * they are replaced with a renderer "Unresolved directive" marker instead. Cycles and excessive depth
 * are guarded. This is the only place assembly crosses file boundaries, so it must never read a path the
 * boundary did not bless.
 *
 * Conditional preprocessor directives (`ifdef`/`ifndef`/`ifeval`) are evaluated here ONLY to GATE
 * INCLUDES: an `include::` wrapped by a conditional region that is inactive for the current
 * document-order attribute state is NOT expanded (its target is never read). The directive lines
 * themselves — and any content-level (non-include) conditional content — are left verbatim in the
 * assembled source so the renderer evaluates content-level conditionals natively with the seeded
 * attributes. Evaluation is `eval`-free (see {@link evaluateConditional}). Nesting, undefined
 * attributes, and unbalanced `endif`/unclosed `if` are tolerated without aborting the assembly.
 */

/** Reads a project-relative path's content, or null if unavailable. */
export type ProjectFileReader = (path: string) => string | null;

/** Discriminated result of resolving a sandbox-confined include target. */
export type SandboxResolution =
  | {
      /** Resolution succeeded. */
      ok: true;
      /** Normalized, project-relative path. */
      path: string;
    }
  | {
      /** Resolution was rejected. */
      ok: false;
      /** Why the target was rejected (e.g. `absolute`, `remote`, `traversal`, `empty`, `invalid`). */
      reason: string;
    };

/**
 * Resolves an include target (referenced from a project-relative file) into a sandbox-confined
 * project-relative path, or rejects it. The concrete policy is supplied by the caller so app and package
 * consumers can enforce their own boundary without cross-importing.
 */
export type SandboxPathResolver = (fromPath: string, target: string) => SandboxResolution;

/** What an include of a target Asciidoctor reads as a URL resolves to: no project file. */
const URI_TARGET: SandboxResolution = { ok: false, reason: 'remote' };

/**
 * Builds the passthrough placeholder emitted in place of a hidden include body (hide mode). The concrete
 * markup is renderer-specific, so it is injected rather than hard-coded here.
 */
export type IncludePlaceholderBuilder = (target: string) => string;

/** The I/O and path-policy seams the assembly primitive depends on. */
export interface AssembleIncludesDependencies {
  /** Returns a project-relative path's content, or null if unavailable. */
  readFile: ProjectFileReader;
  /** Resolves + sandbox-confines an include target relative to its referencing file. */
  resolveSandboxedPath: SandboxPathResolver;
  /** Builds the hidden-include placeholder block (only invoked in hide mode). */
  buildPlaceholder: IncludePlaceholderBuilder;
}

/** A directive that could not be safely assembled, with the reason it was rejected. */
export interface AssembledIncludeRejection {
  /** The project-relative path of the file containing the directive. */
  from: string;
  /** The raw include target. */
  target: string;
  /** Why it was not assembled: a sandbox rejection reason, or `not-found` / `cycle` / `depth` / `limit`. */
  reason: string;
}

/** One entry in the assembled-line → source-file provenance map. */
export interface AssembledSourceMapEntry {
  /** Project-relative path of the source file. */
  path: string;
  /** 1-based line number within that source file. */
  sourceLine: number;
}

/**
 * A parallel array to the assembled content: `lineToSource[i]` gives the origin of assembled line
 * `i+1` (0-indexed here). Only produced when `options.withSourceMap` is set.
 */
export interface AssembledSourceMap {
  /** Parallel array to assembled content: entry `i` gives the origin of assembled line `i+1`. */
  lineToSource: AssembledSourceMapEntry[];
}

/** Result of assembling a document tree from a root file. */
export interface AssembleIncludesResult {
  /** The assembled document with in-sandbox includes inlined. */
  content: string;
  /** Every directive that was rejected or could not be resolved, in encounter order. */
  unresolved: AssembledIncludeRejection[];
  /** Provenance map (assembled line → source file + line). Only present when `options.withSourceMap` was set. */
  sourceMap?: AssembledSourceMap;
}

/** Bounds and attribute-seeding options for {@link assembleIncludes}. */
export interface AssembleIncludesOptions {
  /** Maximum include nesting depth. */
  maxDepth?: number;
  /** Global ceiling on the total number of include expansions across the whole assembly. */
  maxExpansions?: number;
  /** Attribute state already in effect where the root's content begins (intrinsics + API attributes). */
  seedAttributes?: ReadonlyMap<string, string>;
  /** When false, suppress included bodies (hide mode) while preserving attribute state. */
  showIncludes?: boolean;
  /** When true, emit a provenance map (assembled line → source). */
  withSourceMap?: boolean;
  /** The `:leveloffset:` already in effect where the root is included in the wider document. */
  baseOffset?: number;
}

// An attribute SET entry whose value may wrap: `:name: value` (a prefix/suffix unset has no value to
// continue). Group 1 = name, group 2 = the (raw) value. Used by the assembler to detect a wrapped
// value so its continuation lines can be joined for attribute tracking.
const ATTR_SET_LINE_RE = /^:([A-Za-z0-9][\w-]*):[ \t]*((?:[^ \t].*)?)$/;
// A trailing `\` (after optional whitespace) continues an attribute value onto the next line.
const VALUE_CONTINUATION_RE = /\\[ \t]*$/;
// The single-line conditional form `ifdef::flag[include::target[attrs]]` — the conditional's text is
// itself an include directive. Group 1 = the `if*` directive head (re-parsed via parseConditional for
// the gating decision), group 2 = the inner include target, group 3 = the inner include attribute list.
const INLINE_INCLUDE_COND_RE = /^[ \t]*(if(?:def|ndef|eval)::[^[\n]*\[)include::([^[\n]+)\[([^\]\n]*)\]\]\s*$/;
const DEFAULT_MAX_DEPTH = 64;
// A GLOBAL ceiling on the total number of include expansions across the whole assembly. The per-chain
// cycle guard only stops a file from including itself transitively; it does NOT stop the same file
// being re-included along many distinct paths (a diamond / doubling fan-out), which is exponential in
// depth and can OOM/pin the worker on attacker-authored content. This budget bounds total work — and
// therefore total assembled output — regardless of include-graph shape (client-DoS guard). It is
// generous enough for legitimate multi-file books (thousands of includes) while capping pathological
// fan-out; once spent, every further include is gated off with the `limit` reason.
const DEFAULT_MAX_EXPANSIONS = 10_000;

// Matches any attribute-entry line: set (`:name: value`), prefix-unset (`:!name:`), or
// suffix-unset (`:name!:`). These are emitted verbatim in hide mode so the renderer sees them
// in document order and resolves attribute state correctly.
const ATTR_ENTRY_RE =
  /^:([A-Za-z0-9][\w-]*):.*$|^:!([A-Za-z0-9][\w-]*):[ \t]*$|^:([A-Za-z0-9][\w-]*)!:[ \t]*$/;

// The document title line (`= Title`, or the Markdown-style `# Title`) that opens a header.
const DOCUMENT_TITLE_RE = /^[=#][ \t]+\S/;

// The single-line form of a conditional, which holds its content in the brackets (`ifdef::flag[text]`):
// group 1 is the directive head, group 2 the content.
const SINGLE_LINE_CONDITIONAL_RE = /^(ifn?def::[^[\]]*)\[(.+)\]$/;

// A block-attribute or block-anchor line (`[[top]]`, `[.role]`), which the header parser skips above
// the title.
const BLOCK_ATTRIBUTE_LINE_RE = /^\[[^\n]*\][ \t]*$/;

// A comment line: `//` not followed by a third `/` (`///x` is text, as in Asciidoctor).
const COMMENT_LINE_RE = /^\/\/(?!\/)/;

// The fence of a comment block: four or more slashes and nothing else. The block ends at the same line.
const COMMENT_FENCE_RE = /^\/{4,}$/;

/**
 * True when an included file holds more than a document header may: text, or an include of its own, which may
 * bring some. A file of attribute entries belongs to the header it is included in.
 */
function holdsBody(content: string): boolean {
  let continues = false;
  return content.split('\n').some((line) => {
    const isValue = continues;
    continues = (isValue || ATTR_ENTRY_RE.test(line)) && VALUE_CONTINUATION_RE.test(line);
    return !isValue && line.trim() !== '' && !isHeaderMetadataLine(line);
  });
}

/** True when a piece of output holds an attribute entry; a hidden include's entries come as one piece. */
function holdsAttributeEntry(piece: string): boolean {
  return piece.split('\n').some((line) => ATTR_ENTRY_RE.test(line));
}

/** True for a root line Asciidoctor consumes without ending the header: a comment or an attribute entry. */
function isHeaderMetadataLine(line: string): boolean {
  return COMMENT_LINE_RE.test(line) || ATTR_ENTRY_RE.test(line);
}

/** True for a line the preprocessor resolves before the header parser sees it: an include or a conditional. */
function isPreprocessorLine(line: string): boolean {
  return INCLUDE_LINE_RE.test(line) || /^[ \t]*(?:if(?:def|ndef|eval)|endif)::/.test(line);
}

/**
 * True for a block attribute line that names a block style (`[abstract]`, `[source,ruby]`), as opposed
 * to an anchor, an id or a role (`[[top]]`, `[#top]`, `[.lead]`). Asciidoctor reads a title under a
 * style as a level-0 section, not as the document title, and parses no header.
 */
function namesBlockStyle(line: string): boolean {
  if (!BLOCK_ATTRIBUTE_LINE_RE.test(line) || line.startsWith('[[')) return false;
  const first = line.slice(1, line.lastIndexOf(']')).split(',')[0].trim();
  return /^[A-Za-z]/.test(first) && !first.includes('=');
}

// The phase after a header line that is neither blank, a comment nor an attribute entry: the author line,
// then the revision line, then the body.
const HEADER_LINE_AFTER = { author: 'revision', revision: 'after', after: 'body' } as const;

/**
 * Follows Asciidoctor's document-header parse over the root file, one line at a time, so hide mode can
 * keep placeholder blocks out of the header.
 *
 * Above the title, blank, comment, attribute-entry and block-attribute lines and comment blocks are
 * skipped; a block style or a block title over the title makes it a section, so there is no header.
 * After the title, attribute entries, comments and comment blocks are consumed between an author line
 * and a revision line (each simply the next line that is not blank: Asciidoctor's revision pattern
 * accepts almost any text), and the header ends at a blank line or at the first other line after them.
 * A hidden include contributes only attribute entries, so an include or conditional line never moves
 * the walk.
 */
class HeaderWalk {
  private phase: 'pre' | 'author' | 'revision' | 'after' | 'body' = 'pre';
  /** True once a block style line has been read above the title. */
  private styled = false;
  /**
   * True while an untitled document still sits in a run of attribute entries, with nothing but
   * entries and comment lines since: an include there is part of the header, as one under a title is.
   * A blank line or a block attribute line ends the run.
   */
  private entryRun = false;
  /** True when the next line underlines the title just read. */
  private titleUnderline = false;
  /** The fence of the comment block the walk is inside, or `null`. */
  private commentFence: string | null = null;

  /**
   * Moves past `lines[index]`.
   *
   * @param lines - Every line of the root file.
   * @param index - The line being read; called once per line of an active region, in order.
   */
  advance(lines: readonly string[], index: number): void {
    // Asciidoctor strips trailing whitespace from every line before it reads one.
    const line = lines[index].trimEnd();
    if (this.phase === 'body') return;
    if (this.commentFence !== null) {
      if (line === this.commentFence) this.commentFence = null;
      return;
    }
    if (COMMENT_FENCE_RE.test(line)) {
      this.commentFence = line;
      return;
    }
    if (isPreprocessorLine(line)) return;
    const blank = line.trim() === '';
    if (this.titleUnderline) {
      this.titleUnderline = false;
      return;
    }
    if (this.phase === 'pre') {
      // A title over its underline (`Guide` over `=====`) opens a header as `= Guide` does.
      this.titleUnderline = index + 1 < lines.length && setextTitleLevel(line, lines[index + 1]) === 0;
      this.entryRun = ATTR_ENTRY_RE.test(line) || (this.entryRun && COMMENT_LINE_RE.test(line));
      if (this.titleUnderline || DOCUMENT_TITLE_RE.test(line)) this.phase = this.styled ? 'body' : 'author';
      else if (namesBlockStyle(line)) this.styled = true;
      else if (!blank && !isHeaderMetadataLine(line) && !BLOCK_ATTRIBUTE_LINE_RE.test(line)) this.phase = 'body';
    } else if (blank) {
      this.phase = 'body';
    } else if (!isHeaderMetadataLine(line)) {
      this.phase = HEADER_LINE_AFTER[this.phase];
    }
  }

  /**
   * Whether the walk is still above the document title, where it is not yet known whether a header
   * follows.
   *
   * @returns `true` before the title, or the first body line, has been read.
   */
  isAboveTitle(): boolean {
    return this.phase === 'pre';
  }

  /**
   * Whether the walk is inside a comment block, where an include shows nothing.
   *
   * @returns `true` between the fences of a comment block in or above the header.
   */
  isInComment(): boolean {
    return this.commentFence !== null;
  }

  /**
   * Whether the walk is inside the document header: under the title, or in the run of entries an
   * untitled document opens with.
   *
   * @returns `true` where a placeholder block would end the header.
   */
  isInHeader(): boolean {
    return this.phase === 'author' || this.phase === 'revision' || this.phase === 'after' ||
      (this.phase === 'pre' && this.entryRun);
  }
}

/**
 * Format an ABSOLUTE `:leveloffset:` value entry body. The assembler emits absolute offsets (a bare
 * number, e.g. `2` or `0`) — never a relative `+N`/`-N` — so re-emitting one deterministically sets
 * the offset and an unbalanced child cannot corrupt the surrounding value.
 */
function absolute(value: number): string {
  return `${value}`;
}

// A tag marker comment line: `// tag::NAME[]` / `// end::NAME[]` (the AsciiDoc default `//` style,
// plus the `#` and `;;` comment styles), capturing the kind (`tag`/`end`) and the region NAME. The
// marker lines themselves are EXCLUDED from a tag-filtered slice.
const TAG_MARKER_RE = /^[ \t]*(?:\/\/|#|;;)[ \t]*(tag|end)::([^[\]]*)\[\][ \t]*$/;

/**
 * Select the lines of `source` chosen by `selectors`, excluding the `// tag::`/`// end::` marker lines
 * themselves. This reproduces Asciidoctor's tag-filtering algorithm, including the wildcard
 * semantics that distinguish `*` from `**`:
 *  - a bare `name` selects that region; `!name` deselects it.
 *  - `*` selects any TAGGED region but NOT lines outside a region; `**` selects ALL lines (tagged AND
 *    untagged). `**` is applied first regardless of where it appears, then `*` refines tagged lines.
 *  - `!*` selects only untagged content (it implies `**;!*`); `!**` deselects everything.
 *  - when only exclusions are given, every other line is selected by default.
 * A non-matching selector simply yields no lines (graceful empty slice).
 */
function selectTaggedLines(source: string, selectors: readonly string[]): string {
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
    wildcard = directives.get('*');
    directives.delete('*');
    select = baseSelect = !wildcard;
  } else {
    // No wildcard: select everything by default only when every directive is an exclusion.
    select = baseSelect = ![...directives.values()].includes(true);
  }

  // Stack of [tagName, selectWhileOpen]; restoring on `end::` reproduces include-scoped nesting.
  const stack: Array<[string, boolean]> = [];
  let activeTag: string | null = null;
  const kept: string[] = [];
  for (const line of source.split('\n')) {
    const marker = TAG_MARKER_RE.exec(line);
    if (marker !== null) {
      const name = marker[2].trim();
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
      }
      // Marker lines are never emitted.
      continue;
    }
    if (select) kept.push(line);
  }
  return kept.join('\n');
}

/**
 * Select the 1-based line ranges of `source` chosen by `ranges`, preserving original line order. A
 * `[start, null]` range is open-ended (to EOF). Out-of-range bounds simply contribute nothing, so an
 * entirely out-of-range selection yields an empty slice (graceful).
 */
function selectLineRanges(source: string, ranges: ReadonlyArray<readonly [number, number | null]>): string {
  const lines = source.split('\n');
  const keep = (oneBased: number): boolean =>
    ranges.some(([start, end]) => oneBased >= start && (end === null || oneBased <= end));
  return lines.filter((_line, index) => keep(index + 1)).join('\n');
}

/**
 * Assemble the document rooted at `rootPath`, inlining sandbox-approved includes.
 *
 * @param rootPath - The project-relative path of the root (main) file.
 * @param dependencies - Injected I/O (`readFile`), sandbox path policy (`resolveSandboxedPath`), and
 *   hidden-include placeholder builder (`buildPlaceholder`). No path policy or I/O is hard-coded here.
 * @param options - Optional `maxDepth` (default 64) bounding include nesting, `maxExpansions`
 *   (default 10000) — a GLOBAL ceiling on the total number of include expansions guarding against
 *   exponential fan-out (a file re-included along many paths) that the per-chain cycle guard cannot
 *   catch — and `seedAttributes`:
 *   the attribute state already in effect when the root's content begins but NOT written as `:name:`
 *   lines in the source — the renderer's intrinsics (`backend-html5`, `filetype-html`, `doctype-article`,
 *   …) and any API-seeded values. They must be in scope so conditional include-gating and `{attr}`
 *   target substitution agree with the eventual render; an in-document entry still overrides a seed
 *   (document order wins). Defaults to ∅. `showIncludes` (default `undefined`, treated as `true`)
 *   controls hide mode: when `false`, included file bodies are suppressed and replaced with a
 *   passthrough placeholder block, while attribute-entry lines are still emitted so the renderer
 *   resolves attribute state correctly.
 * @returns The assembled content and the list of unresolved/rejected directives.
 */
export function assembleIncludes(
  rootPath: string,
  dependencies: AssembleIncludesDependencies,
  options: AssembleIncludesOptions = {},
): AssembleIncludesResult {
  const { readFile, resolveSandboxedPath, buildPlaceholder } = dependencies;
  const maxDepth = options.maxDepth ?? DEFAULT_MAX_DEPTH;
  const maxExpansions = options.maxExpansions ?? DEFAULT_MAX_EXPANSIONS;
  // Total include expansions performed so far, across every path of the walk — the global fan-out budget.
  let expansions = 0;
  const unresolved: AssembledIncludeRejection[] = [];
  // Attribute values accumulate across the assembled tree so `include::{partsdir}/x.adoc[]`
  // resolves like Asciidoctor (document order; a parent's definitions are in scope for its includes).
  // Seeded with the attributes already in effect at the root (intrinsics + API attributes) so gating
  // and path substitution match the render; in-document entries override them in document order.
  const attributes = new Map<string, string>(options.seedAttributes);
  // When false, hide included bodies and emit attribute-entry lines only.
  const hideMode = options.showIncludes === false;
  // Source-map accumulator: collects one entry per assembled output line when withSourceMap is true.
  // Indexed in the same order as content.split('\n'). Null when not requested (avoids overhead).
  const withSM = options.withSourceMap === true;
  const sourceMapAccumulator: AssembledSourceMapEntry[] = [];

  // `baseOffset` is the `:leveloffset:` in effect when this file's content begins (the offset its
  // own include applied). Attribute-form `:leveloffset:` entries inside the file shift a running
  // `offset` relative to that base; an unset returns to it. When an include ends, the assembler
  // re-emits the enclosing file's `offset` so a child's offset change cannot leak past its include
  // (Asciidoctor scopes attribute changes to the include; the inlined assembly must match).
  // `overrideContent`, when provided, is the already-sliced (tag-/line-filtered) source to expand in
  // place of the file's raw content — slicing happens on the RAW child source BEFORE expansion, so
  // nested includes inside a kept region still expand, and attribute/leveloffset resolution applies
  // to the slice exactly as it would to a whole include.
  // `emit` controls whether non-attribute lines are included in the output. When `false` (used for
  // hidden subtrees in hide mode), only attribute-entry lines are emitted so the attribute state
  // is preserved for downstream content while the body is suppressed.
  const expand = (
    path: string,
    stack: readonly string[],
    depth: number,
    baseOffset: number,
    overrideContent: string | undefined,
    emit: boolean,
    sources: AssembledSourceMapEntry[] | null,
  ): string => {
    const content = overrideContent ?? readFile(path);
    if (content === null) return '';
    const out: string[] = [];
    let offset = baseOffset;
    // A stack of open conditional regions within THIS file (the shared gating authority), each marked
    // active/inactive at the point it opened (evaluated against the document-order attribute state then
    // in scope). An include is gated only when EVERY enclosing region is active; a single inactive
    // ancestor suffices to skip it. An empty/unparseable opener (`ifeval::[]`) still balances its
    // `endif`. The directive lines that open/close regions are still emitted verbatim for the renderer.
    const conditionals = new ConditionalRegionStack();
    // A passthrough block inside the root's document header is not parsed as a block: the header takes
    // its opening `++++` as an author or revision line, which leaves every later `++++` paired with the
    // wrong partner and turns each later placeholder into escaped text. A hidden include in the header
    // therefore contributes only its attribute entries. Only the root can have a header.
    const header = depth === 0 && overrideContent === undefined ? new HeaderWalk() : null;
    const lines = content.split('\n');

    // Placeholders held back above the title until it is known whether a header follows: the title
    // drops them (they would sit in the header), the first body line lets them out just before it.
    const pending: { block: string; directiveLine: number; at: number }[] = [];
    // Lets each held placeholder out where its include stood, above the run of anchor, block attribute
    // and comment lines that ends its stretch of output: those belong to the block that comes next (the
    // next held include, or the first body block), not to this placeholder.
    const releasePending = (): void => {
      // Last first, so the positions of the earlier ones still hold.
      for (let index = pending.length - 1; index >= 0; index--) {
        const held = pending[index];
        const end = index + 1 < pending.length ? pending[index + 1].at : out.length;
        let at = end;
        while (at > held.at && (BLOCK_ATTRIBUTE_LINE_RE.test(out[at - 1]) || COMMENT_LINE_RE.test(out[at - 1]) || out[at - 1].trim() === '')) at--;
        while (at < end && out[at].trim() === '') at++;
        // Attribute entries a later held include contributed are header material: every placeholder
        // stays below them.
        let entries = out.length;
        while (entries > held.at && !holdsAttributeEntry(out[entries - 1])) entries--;
        // An entry's value may go on over the next lines.
        while (entries > held.at && entries < out.length && VALUE_CONTINUATION_RE.test(out[entries - 1])) entries++;
        if (at < entries) {
          at = entries;
          while (at < out.length && out[at].trim() === '') at++;
        }
        if (sources !== null) {
          const lineAt = out.slice(0, at).reduce((count, entry) => count + entry.split('\n').length, 0);
          sources.splice(lineAt, 0, ...held.block.split('\n').map(() => ({ path, sourceLine: held.directiveLine })));
        }
        out.splice(at, 0, held.block);
      }
      pending.length = 0;
    };

    // The hide-mode placeholder for one include, attributed to its directive line; nothing where it
    // would break the document header or stand in a comment block, and held back above the title.
    // In the entries an untitled document opens with, an include that brings text, or cannot be read, stands in the body, unless a title follows.
    const placeholder = (target: string, directiveLine: number, included?: string): string[] => {
      if (header?.isInComment()) return [];
      if (header?.isInHeader() && !(header.isAboveTitle() && (included === undefined || holdsBody(included)))) return [];
      const block = buildPlaceholder(target);
      if (header?.isAboveTitle()) {
        pending.push({ block, directiveLine, at: out.length });
        return [];
      }
      if (sources !== null) for (let index = 0; index < block.split('\n').length; index++) sources.push({ path, sourceLine: directiveLine });
      return [block];
    };

    // Resolve + expand a single include target (sandbox-confined) at the current `offset`, returning
    // the lines to emit: the inlined child wrapped in absolute `:leveloffset:` set/restore entries, or
    // a single "Unresolved directive" marker line when the target is rejected/cyclic/too deep/missing.
    // Shared by the whole-line include path and the single-line `ifdef::flag[include::…]` form.
    // `directiveLine` is the 1-based source line of the include directive in the current file, used
    // to attribute synthesized/placeholder lines in the source map.
    const expandIncludeLine = (rawTarget: string, attributeList: string, directiveLine: number): string[] => {
      const target = substitutePathAttributes(rawTarget, attributes);
      // Asciidoctor refuses to include a target it reads as a URL (`ch:one.adoc`), and so does the app.
      const resolved = readsAsUri(target) ? URI_TARGET : resolveSandboxedPath(path, target);
      if (!resolved.ok) {
        unresolved.push({ from: path, target: rawTarget, reason: resolved.reason });
        if (!emit) return [];
        if (hideMode) {
          return placeholder(rawTarget, directiveLine);
        }
        if (sources !== null) sources.push({ path, sourceLine: directiveLine });
        return [`Unresolved directive in ${path} - include::${rawTarget}[]`];
      }
      if (stack.includes(resolved.path)) {
        unresolved.push({ from: path, target: rawTarget, reason: 'cycle' });
        if (!emit) return [];
        if (hideMode) {
          return placeholder(resolved.path, directiveLine);
        }
        if (sources !== null) sources.push({ path, sourceLine: directiveLine });
        return [`Unresolved directive in ${path} - include::${rawTarget}[]`];
      }
      if (depth + 1 > maxDepth) {
        unresolved.push({ from: path, target: rawTarget, reason: 'depth' });
        if (!emit) return [];
        if (hideMode) {
          return placeholder(resolved.path, directiveLine);
        }
        if (sources !== null) sources.push({ path, sourceLine: directiveLine });
        return [`Unresolved directive in ${path} - include::${rawTarget}[]`];
      }
      const rawContent = readFile(resolved.path);
      if (rawContent === null) {
        unresolved.push({ from: path, target: rawTarget, reason: 'not-found' });
        if (!emit) return [];
        if (hideMode) {
          return placeholder(resolved.path, directiveLine);
        }
        if (sources !== null) sources.push({ path, sourceLine: directiveLine });
        return [`Unresolved directive in ${path} - include::${rawTarget}[]`];
      }
      // Global fan-out budget: the cycle guard above only blocks an ancestor-chain repeat, so a file
      // re-included along many sibling/diamond paths would otherwise expand exponentially. Once the
      // total budget is spent, refuse further expansions so the worker cannot be driven to OOM by
      // attacker-authored content. Only a real expansion (a found target) counts — a not-found read
      // above expands nothing, so it must not deplete the budget and gate off later valid includes.
      if (expansions >= maxExpansions) {
        unresolved.push({ from: path, target: rawTarget, reason: 'limit' });
        if (!emit) return [];
        if (hideMode) {
          return placeholder(resolved.path, directiveLine);
        }
        if (sources !== null) sources.push({ path, sourceLine: directiveLine });
        return [`Unresolved directive in ${path} - include::${rawTarget}[]`];
      }
      expansions += 1;
      // Partial include: slice the RAW child source by `tags=`/`lines=` BEFORE expansion. `lines=`
      // is applied first (a raw line range), then `tags=` region selection — Asciidoctor applies a
      // single filter per directive, but applying both deterministically (lines then tags) keeps the
      // common single-selector case exact and never throws. A non-matching/out-of-range selection
      // yields an empty slice, which inlines as no content without breaking the surrounding doc.
      // `null` from either parser means "no filter" (whole content).
      let childSource = rawContent;
      const lineRanges = parseIncludeLines(attributeList);
      if (lineRanges !== null) childSource = selectLineRanges(childSource, lineRanges);
      const tagSelectors = parseIncludeTags(attributeList);
      if (tagSelectors !== null) childSource = selectTaggedLines(childSource, tagSelectors);
      // The child renders at the offset in effect here plus its include's `leveloffset=` option.
      // The `leveloffset=` OPTION form is include-scoped (Asciidoctor restores the offset after the
      // include ends), so the parent emits an absolute set before the child and an absolute restore
      // afterwards. The attribute-form `:leveloffset:` INSIDE the child is NOT include-scoped — it
      // persists into the parent exactly as any other attribute change would (AsciiDoc semantics). In
      // that case no restore is emitted; the child's accumulated lines (which already contain the
      // verbatim `:leveloffset: +N` entry) leave the offset shifted for subsequent content.
      const hasLevelOffsetOption = hasIncludeLevelOffsetOption(attributeList);
      const childOffset = offset + parseIncludeLevelOffset(attributeList);

      if (!emit || hideMode) {
        // Hidden subtree (emit:false) OR visible-but-hide-mode: expand child for attributes only.
        // In emit:false mode we are already inside a suppressed subtree — no placeholder emitted here.
        // In emit:true + hideMode: emit a placeholder for this top-level include, then scan the child
        // for attribute entries only (emit:false). Sources are NOT tracked inside emit:false scans —
        // the parent attributes all resulting lines to the include directive.
        const childAttributes = expand(resolved.path, [...stack, resolved.path], depth + 1, childOffset, childSource, false, null);
        const lines: string[] = [];
        // The placeholder block comes first, ending any paragraph above it before the child's entries.
        if (hideMode && emit) lines.push(...placeholder(resolved.path, directiveLine, childSource));
        if (childOffset !== offset) {
          lines.push(`:leveloffset: ${absolute(childOffset)}`);
          if (emit && sources !== null) sources.push({ path, sourceLine: directiveLine });
        }
        // Attribute entries from the child are attributed to the include directive's line. A child that
        // defines none adds no line at all: an empty one would be a blank line, which ends a header.
        if (childAttributes !== '') {
          if (emit && sources !== null) {
            for (let index = 0; index < childAttributes.split('\n').length; index++) sources.push({ path, sourceLine: directiveLine });
          }
          lines.push(childAttributes);
        }
        if (hasLevelOffsetOption) {
          lines.push(`:leveloffset: ${absolute(offset)}`);
          if (emit && sources !== null) sources.push({ path, sourceLine: directiveLine });
        }
        return lines;
      }

      // Show mode (emit:true, !hideMode): full expansion.
      // Emit the child's absolute offset when the include OPTION shifts it; restore the enclosing
      // offset afterwards (option form is scoped). When no `leveloffset=` option, the child's
      // inlined content already carries any attribute-form `:leveloffset:` entries verbatim — they
      // persist into the parent as native Asciidoctor would let them, so no restore is emitted.
      // Source map: synthesized lines are attributed to the include directive; child lines are tracked
      // by the recursive expand call (passed via `sources`). Push set BEFORE the child expand so the
      // order in `sources` matches the assembled output order.
      const lines: string[] = [];
      if (childOffset !== offset) {
        lines.push(`:leveloffset: ${absolute(childOffset)}`);
        if (sources !== null) sources.push({ path, sourceLine: directiveLine });
      }
      const child = expand(resolved.path, [...stack, resolved.path], depth + 1, childOffset, childSource, true, sources);
      lines.push(child);
      if (hasLevelOffsetOption) {
        lines.push(`:leveloffset: ${absolute(offset)}`);
        if (sources !== null) sources.push({ path, sourceLine: directiveLine });
      }
      return lines;
    };

    for (let lineIndex = 0; lineIndex < lines.length; lineIndex += 1) {
      const line = lines[lineIndex];
      // Asciidoctor never sees the lines of an inactive conditional region, so they do not move the walk.
      if (header !== null && conditionals.isActive()) {
        const wasAboveTitle = header.isAboveTitle();
        // A single-line conditional (`ifdef::flag[text]`) is the text it holds when active, else nothing.
        const held = SINGLE_LINE_CONDITIONAL_RE.exec(line.trimEnd());
        if (held === null) header.advance(lines, lineIndex);
        else {
          const condition = parseConditional(`${held[1]}[]`);
          if (condition !== null && evaluateConditional(condition, attributes)) header.advance([held[2]], 0);
        }
        if (wasAboveTitle && !header.isAboveTitle()) {
          if (header.isInHeader()) pending.length = 0;
          else releasePending();
        }
      }
      // A region opener (`ifeval::[expr]`, or empty-bracket `ifdef`/`ifndef`) or closer (`endif::[]`)
      // moves the shared region stack; in emit:true mode the directive line is emitted verbatim so
      // the renderer sees the conditional. In emit:false (hidden-subtree attribute scan) the directive
      // is NOT emitted — leaking child conditionals into the parent would corrupt its conditional state.
      // The single-line content form `ifdef::flag[text]` is deliberately NOT a region (no matching
      // endif) — it returns `null` here and falls through to be emitted as text.
      if (conditionals.applyLine(line, attributes) !== null) {
        if (emit) {
          out.push(line);
          if (sources !== null) sources.push({ path, sourceLine: lineIndex + 1 });
        }
        continue;
      }
      // The single-line form `ifdef::flag[include::target[]]` — the gating condition wraps an inline
      // include. Evaluate the condition against current attributes and only expand the inner include
      // when active (and the enclosing regions are too); the directive line is emitted verbatim in
      // emit:true mode so the renderer still sees the conditional. In emit:false mode the line is
      // suppressed so child conditionals do not corrupt the parent's preprocessor state.
      const inlineCond = INLINE_INCLUDE_COND_RE.exec(line);
      if (inlineCond !== null) {
        if (emit) {
          out.push(line);
          if (sources !== null) sources.push({ path, sourceLine: lineIndex + 1 });
        }
        const condition = parseConditional(inlineCond[1] + ']');
        const active = condition !== null && evaluateConditional(condition, attributes);
        if (active && conditionals.isActive()) out.push(...expandIncludeLine(inlineCond[2], inlineCond[3], lineIndex + 1));
        continue;
      }
      const match = INCLUDE_LINE_RE.exec(line);
      if (!match) {
        // A wrapping attribute value (`:name: value \` continued on the next line) must be JOINED
        // before tracking, because applyLineAttributes works on a single physical line and would
        // otherwise track only the first fragment (with the trailing `\`). Each physical line is still
        // emitted verbatim so the renderer performs its own native join and `data-source-line` mapping
        // is preserved — only the value the assembler TRACKS is joined.
        // Attribute-set continuation lines are always emitted (even in emit:false mode) because they
        // constitute attribute-entry lines that must survive into the assembled output.
        const setEntry = ATTR_SET_LINE_RE.exec(line);
        if (setEntry !== null && VALUE_CONTINUATION_RE.test(setEntry[2])) {
          out.push(line);
          if (sources !== null) sources.push({ path, sourceLine: lineIndex + 1 });
          let joined = setEntry[2];
          while (VALUE_CONTINUATION_RE.test(joined) && lineIndex + 1 < lines.length) {
            lineIndex += 1;
            const continuation = lines[lineIndex];
            out.push(continuation);
            if (sources !== null) sources.push({ path, sourceLine: lineIndex + 1 });
            joined = joined.replace(VALUE_CONTINUATION_RE, '').trimEnd() + ' ' + continuation.trim();
          }
          applyLineAttributes(`:${setEntry[1]}: ${joined.trimEnd()}`, attributes);
          offset = applyLevelOffsetEntry(line, offset, baseOffset);
          continue;
        }
        // Apply this line's attribute effects in document order so an include sees only the
        // attributes defined ABOVE it (matching extraction / Asciidoctor): set/unset and inline
        // `{set:}` all count, with soft-set precedence. A parent's definitions persist into its
        // includes, but an attribute defined (or unset) after an include is not in scope for it.
        if (emit) {
          applyLineAttributes(line, attributes);
          // Track the attribute-form `:leveloffset:` in effect so a later include's restoration knows
          // the enclosing offset to return to. The line itself is still emitted for the renderer.
          offset = applyLevelOffsetEntry(line, offset, baseOffset);
          // In hide mode, substitute known attribute references in prose lines so the assembled
          // content already reflects the values defined by hidden includes — the writer sees resolved
          // values in the preview rather than raw `{attr}` placeholders.
          // Attribute-entry lines are emitted verbatim (they define attributes, not reference them);
          // non-entry prose lines have their `{name}` refs expanded against the current attribute map.
          const emittedLine =
            hideMode && !ATTR_ENTRY_RE.test(line)
              ? substitutePathAttributes(line, attributes)
              : line;
          out.push(emittedLine);
          if (sources !== null) sources.push({ path, sourceLine: lineIndex + 1 });
        } else {
          // emit:false — keep bookkeeping but only emit attribute-entry lines.
          // Snapshot the attribute map to detect inline {set:} mutations on non-attribute-entry prose.
          const isAttributeEntry = ATTR_ENTRY_RE.test(line);
          const previousSnapshot = isAttributeEntry ? null : new Map(attributes);
          applyLineAttributes(line, attributes);
          offset = applyLevelOffsetEntry(line, offset, baseOffset);
          if (isAttributeEntry) {
            // Attribute-entry lines are always emitted so the renderer sees them in document order.
            out.push(line);
          } else if (previousSnapshot !== null) {
            // Prose line: check whether an inline {set:name:value} mutated the attribute map and, if
            // so, emit synthetic `:name: value` lines so the change survives into the assembled output.
            for (const [key, value] of attributes) {
              if (previousSnapshot.get(key) !== value) {
                out.push(`:${key}: ${value}`);
              }
            }
            for (const key of previousSnapshot.keys()) {
              if (!attributes.has(key)) {
                out.push(`:${key}!:`);
              }
            }
          }
        }
        continue;
      }
      // A whole-line `include::` inside an inactive conditional branch is gated off. In emit:true mode
      // the line is left verbatim so the renderer sees the directive (it cannot read the path anyway).
      // In emit:false (hidden-subtree attribute scan) the line is suppressed: a raw include:: from a
      // suppressed child must not surface in the assembled output where the renderer would try to
      // resolve it in the parent context. Target is never resolved or read in either case.
      if (!conditionals.isActive()) {
        if (emit) {
          out.push(line);
          if (sources !== null) sources.push({ path, sourceLine: lineIndex + 1 });
        }
        continue;
      }
      out.push(...expandIncludeLine(match[1].trim(), match[2], lineIndex + 1));
    }
    // No title came, so no header: the held placeholders follow everything else.
    releasePending();
    return out.join('\n');
  };

  if (readFile(rootPath) === null) {
    return { content: '', unresolved: [{ from: '', target: rootPath, reason: 'not-found' }] };
  }
  const sources = withSM ? sourceMapAccumulator : null;
  // `baseOffset` is the `:leveloffset:` already in effect where the ROOT of this assembly is included in
  // the wider document — non-zero only when a NON-ROOT file is assembled/previewed on its own (its
  // include-point offset). Every absolute `:leveloffset:` set/restore the assembler emits around an
  // include is then computed relative to this base, so it composes with (rather than clobbers) the
  // inherited offset the caller separately seeds as a document attribute. 0 for a true root document.
  const content = expand(rootPath, [rootPath], 0, options.baseOffset ?? 0, undefined, true, sources);
  if (!withSM) return { content, unresolved };
  return { content, unresolved, sourceMap: { lineToSource: sourceMapAccumulator } };
}
