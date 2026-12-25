import { applyLineAttributes, directivelessRanges, flatGatingScope, lineAsRead, linePlaces, verbatimRanges } from '@asciidocollab/asciidoc-core';
import { ConditionalRegionStack } from './conditional-regions';
import { RENDER_INTRINSIC_ATTRIBUTES } from './render-intrinsics';

/** No names unset: the default for a file no includer unsets anything above. */
const NO_UNSETS: ReadonlySet<string> = new Set();

/**
 * The attributes the editor decides the HTML preview's conditional regions with, and resolves `{attr}`
 * references in titles against: the renderer's own attributes and the project's render options, with
 * the file's resolved scope over them. Without the first, an `ifdef::backend-html5[]` region the
 * preview shows would read as skipped, and a `{backend}` title would stay unresolved. The flags
 * Asciidoctor derives from the doctype follow the doctype the scope ends up with, so a `:doctype: book`
 * opens `ifdef::doctype-book[]` and closes `ifdef::doctype-article[]` as the render does.
 *
 * @param scope - The file's resolved scope: what it inherits and sets (lowercase name → value).
 * @param gating - The renderer's attributes with the project's render options over them, as the
 *   project index gives them; the HTML renderer's alone when no index is known.
 * @param unsets - The names the file's includers unset above it, which hide a render option too.
 * @returns A new map, the scope winning where both name an attribute.
 */
export function withRenderGating(
  scope: ReadonlyMap<string, string>,
  gating: ReadonlyMap<string, string> = RENDER_INTRINSIC_ATTRIBUTES,
  unsets: ReadonlySet<string> = NO_UNSETS,
): ReadonlyMap<string, string> {
  const kept = [...gating].filter(([name]) => !unsets.has(name));
  return new Map(flatGatingScope(new Map([...kept, ...scope])));
}

/** Per line of a text, 1-based (index 0 unused): whether a conditional region the render skips holds it. */
export interface RegionLines {
  /** True for a line inside a region the render skips; a directive line follows the stack after it. */
  readonly inactive: readonly boolean[];
  /** True for an `ifdef`/`ifndef`/`ifeval`/`endif` line, which moves the regions and is no content. */
  readonly directive: readonly boolean[];
  /**
   * What the render reads of each line, before it reads blocks: the content of a conditional on one line,
   * or the line itself. Null for a directive, and for what a region or a conditional skips.
   */
  readonly read: ReadonlyArray<string | null>;
}

/**
 * Which lines of a file the render skips with their conditional region, decided in document order as
 * Asciidoctor decides them: each region against the attributes in effect where it opens, so an
 * attribute the file sets below a region does not decide it, and one a skipped region sets applies
 * nowhere. Directives count on every line, as the preprocessor reads them before any block, except
 * inside a comment block, which it skips; an attribute entry inside a verbatim block, a `//` comment
 * or a paragraph is text.
 *
 * @param text - The file's full text.
 * @param start - The attributes in effect at the top of the file: what it inherits, over
 *   {@link withRenderGating}'s renderer attributes and render options.
 * @returns The skipped and the directive lines, and what the render reads of each line.
 */
export function regionLines(text: string, start: ReadonlyMap<string, string>): RegionLines {
  const lines = text.split('\n');
  const inactive: boolean[] = Array.from({ length: lines.length + 1 }, () => false);
  const directive: boolean[] = Array.from({ length: lines.length + 1 }, () => false);
  const read: Array<string | null> = Array.from({ length: lines.length + 1 }, () => null);
  const verbatim = verbatimRanges(text);
  const places = linePlaces(lines);
  const directiveless = directivelessRanges(text, verbatim);
  const attributes = new Map(start);
  const conditionScope = flatGatingScope(attributes);
  const stack = new ConditionalRegionStack();
  let cursor = 0;
  let span = 0;
  let comment = 0;
  for (const [index, line] of lines.entries()) {
    while (span < verbatim.length && verbatim[span].to <= cursor) span += 1;
    while (comment < directiveless.length && directiveless[comment].to <= cursor) comment += 1;
    // The preprocessor reads directives on every line, a verbatim block's included, but skips a comment
    // block whole; an entry in either is text.
    const inComment = comment < directiveless.length && directiveless[comment].from <= cursor;
    directive[index + 1] = !inComment && stack.applyLine(line, conditionScope) !== null;
    const literal = (span < verbatim.length && verbatim[span].from <= cursor) || line.trimStart().startsWith('//');
    if (!directive[index + 1] && stack.isActive()) read[index + 1] = inComment ? line : lineAsRead(line, conditionScope);
    const content = read[index + 1];
    if (!literal && content !== null) applyLineAttributes(content, attributes, places[index] === 'text');
    inactive[index + 1] = !stack.isActive();
    cursor += line.length + 1;
  }
  return { inactive, directive, read };
}
