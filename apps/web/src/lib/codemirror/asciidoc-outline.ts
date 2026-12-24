import { Facet, StateField } from '@codemirror/state';
import type { EditorState, Transaction } from '@codemirror/state';
import {
  computeHeadingLevels,
  headingTitle,
  inheritedHeadingOffsetFacet,
  outlineIncludeContextFacet,
  refreshHeadingLevelsEffect,
  type IncludeResolutionContext,
  type HeadingLevelInfo,
} from './asciidoc-heading-levels';
import { regionLines, withRenderGating } from '@/lib/asciidoc/region-scope';
import { substitutePathAttributes } from '@/lib/asciidoc/include-path';

/** An entry in the section outline panel. */
export interface SectionOutlineEntry {
  /** Effective heading level (0–5, 0 = document title) — the raw marker level shifted by `:leveloffset:`. */
  level: number;
  /** Heading title text, with `{attr}` references resolved against the file's cross-document scope. */
  title: string;
  /** Line number of the heading. */
  line: number;
  /** Document offset of the heading line start. */
  from: number;
  /**
   * True when the heading sits inside a conditional region (`ifdef`/`ifndef`/`ifeval`) that resolves
   * inactive for the current attribute state. Inactive headings are excluded from the
   * outline below — the flag is retained on the entry type for callers that prefer to mark them.
   */
  inactive?: boolean;

  // ── Provenance fields (feature 032: full-document outline across includes) ──
  // Present only in the assembled/full-document outline. Absent (undefined) in the current-file
  // scope, so existing single-file callers compile and behave unchanged.

  /** Project file node id the heading was authored in. */
  sourceFileId?: string;
  /** Project-relative path of the source file (for cross-file navigation). */
  sourcePath?: string;
  /**
   * 1-based line of the heading within its source file (≠ assembled line).
   * Used by cross-file navigation and presence mapping.
   */
  sourceLine?: number;
  /**
   * True when `sourceFileId` equals the currently-open file — drives the open-file mark.
   */
  isOpenFile?: boolean;
}

const EMPTY_SCOPE: ReadonlyMap<string, string> = new Map();

/**
 * Facet carrying an accessor for the open file's RESOLVED cross-document attribute scope (lowercase
 * name → value). The outline reads it to resolve `{attr}` references in heading titles; regions are
 * decided from {@link outlineRegionStartFacet}. It is supplied
 * lazily so a refresh effect re-evaluates the outline once the symbol index resolves new values,
 * without a document edit. Defaults to `() => ∅` (no cross-document scope known).
 */
export const outlineResolvedScopeFacet = Facet.define<
  () => ReadonlyMap<string, string>,
  () => ReadonlyMap<string, string>
>({
  combine: (values) => (values.length > 0 ? values[0] : () => EMPTY_SCOPE),
});

/**
 * The attributes in effect at the top of the open file: what it inherits, over the renderer's
 * attributes and the project's render options. The outline decides conditional regions and heading
 * levels from it in document order, as the conditional dimming does, so an attribute the file sets
 * below a region never decides it. Defaults to the HTML renderer's attributes alone.
 */
export const outlineRegionStartFacet = Facet.define<
  () => ReadonlyMap<string, string>,
  () => ReadonlyMap<string, string>
>({
  combine: (values) => (values.length > 0 ? values[0] : () => DEFAULT_REGION_START),
});

const DEFAULT_REGION_START = withRenderGating(new Map());

/** Reads the current include-path inherited heading-level offset from the facet (0 if unset). */
function inheritedOffset(state: EditorState): number {
  return state.facet(inheritedHeadingOffsetFacet)();
}

/** Reads the open file's include-resolution context from the facet (undefined when none is provided). */
function includeContext(state: EditorState): IncludeResolutionContext | undefined {
  return state.facet(outlineIncludeContextFacet)() ?? undefined;
}

/** Reads the open file's resolved cross-document attribute scope from the facet (empty if unset). */
function resolvedScope(state: EditorState): ReadonlyMap<string, string> {
  return state.facet(outlineResolvedScopeFacet)();
}

/**
 * Derives the section outline from {@link computeHeadingLevels} — the single editor authority for
 * effective heading levels — so it stays consistent with the heading highlight and section folding.
 * Headings whose effective level (raw + `:leveloffset:` + inherited offset) exceeds the max are not
 * headings and are excluded, as are `[discrete]`/`[float]` headings. The
 * document title (effective level 0) IS included so it anchors the outline tree. Titles
 * have their `{attr}` references resolved against the
 * file's cross-document scope, and headings inside an inactive conditional branch are excluded so
 * the outline matches the rendered preview.
 */
function extractHeadings(state: EditorState): SectionOutlineEntry[] {
  const entries: SectionOutlineEntry[] = [];
  const documentText = state.doc.toString();
  const scope = resolvedScope(state);
  // Regions decide in document order from the top of the file, as the dimming decides them.
  const regionStart = state.facet(outlineRegionStartFacet)();
  const inactiveLines = regionLines(documentText, regionStart).inactive;

  // This runs inside a StateField, whose `create`/`update` throwing is FATAL — it would break the whole
  // editor mount (unlike the sibling heading-decoration ViewPlugin, which CM6 fault-isolates). Tracing
  // includes here does cross-file I/O through the project index, so if any index accessor throws, degrade
  // to offset-only levels (no include tracing) rather than take the editor down. `computeHeadingLevels`
  // without a context does no I/O and cannot fail this way, so the fallback is safe.
  let headingLevels: readonly HeadingLevelInfo[];
  try {
    // Without an include context, the levels decide regions from the start the inactive lines above are
    // decided from, so a heading the outline keeps is leveled by the same regions.
    headingLevels = computeHeadingLevels(documentText, inheritedOffset(state), includeContext(state), regionStart);
  } catch {
    headingLevels = computeHeadingLevels(documentText, inheritedOffset(state), undefined, regionStart);
  }

  for (const info of headingLevels) {
    // beyondMax ⇒ not a heading; discrete ⇒ styled but excluded. Level 0 (the document title) IS
    // kept so it anchors the outline tree; only a negative effective level is skipped.
    if (info.beyondMax || info.discrete || info.effectiveLevel < 0) continue;
    // A heading inside a conditional branch that resolves inactive is excluded — it would not render
    // in the preview, so showing it in the outline would mislead navigation.
    if (inactiveLines[info.line]) continue;

    const rawTitle = headingTitle(state.doc.line(info.line).text, info);
    // Resolve `{attr}` references against the resolved scope (unknown refs are left verbatim) so the
    // outline shows the same title the preview renders. Case-insensitive, Asciidoctor semantics.
    const title = substitutePathAttributes(rawTitle, scope).trim();

    entries.push({
      level: info.effectiveLevel,
      title,
      line: info.line,
      from: info.from,
    });
  }

  return entries;
}

/** CM6 StateField that tracks the current section outline from the effective heading levels. */
export const outlineField = StateField.define<SectionOutlineEntry[]>({
  create(state: EditorState) {
    return extractHeadings(state);
  },
  update(entries: SectionOutlineEntry[], tr: Transaction) {
    // Recompute on a doc edit, or when out-of-band state changed and the heading-levels refresh
    // effect is dispatched: the inherited offset OR the resolved cross-document
    // scope changed (the editor mount hook routes both through refreshHeadingLevelsEffect, keeping
    // computeHeadingLevels the single recompute trigger). Either can change effective levels,
    // resolved titles, or inactive-branch marking without a document edit.
    const refreshed = tr.effects.some((effect) => effect.is(refreshHeadingLevelsEffect));
    if (!tr.docChanged && !refreshed) return entries;
    return extractHeadings(tr.state);
  },
});
