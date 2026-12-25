/**
 * The transitive include graph. `buildIncludeGraphWithInheritance` walks `include::` directives from
 * a root file in document order, recording each edge, unresolved target, and — per file — the
 * attributes it inherits at its first include point. Includes inside inactive conditional branches are
 * gated off exactly as the preview assembler gates them, and the attribute accumulation reuses the
 * shared document-order engine so a child sees only what a parent defined ABOVE its include. The single
 * copy shared by the server (`@asciidocollab/domain`) and the editor (`apps/web`).
 */
import type { DocumentTree, IncludeEdge, UnresolvedInclude } from '../types';
import { substitutePathAttributes } from '../attribute-substitution';
import { ConditionalRegionStack } from '../conditional-regions';
import { rangeOf } from './text-ranges';
import { documentOrderEvents, applyAttributeEvent, stripReservedAttributes } from './document-order';
import { gatingScope } from '../render-intrinsics';
import { includedLines } from './level-offset';
import type { LinePlace } from './paragraph-scope';
import { MAX_INCLUDE_DEPTH, MAX_INCLUDE_EXPANSIONS, MAX_INCLUDED_CHARACTERS, holdsDirectives, selectIncludedPart } from './include-selectors';

/** The include graph plus, per file, the attributes it inherits from its ancestors. */
export interface IncludeGraphResult {
  /** The transitive include graph rooted at the start file. */
  tree: DocumentTree;
  /**
   * Maps a file id to the attributes (lowercase name → value) it inherits from its ancestor files
   * at the document-order point the file's `include::` directive is reached. Empty for the root and
   * for files reached through multiple paths (the first visit wins). A file the render only shows as it
   * is (one of the tree's `verbatimNodes`) inherits nothing and has no entry. A child therefore inherits
   * only the parent attributes defined ABOVE its include — including `:imagesdir:` and any
   * `{attr}` used in its own macro targets — and NOT those a parent defines after the include.
   */
  inheritedAttributes: Map<string, ReadonlyMap<string, string>>;
  /**
   * Maps a file id to the names its ancestor files unset (`:name!:`) above its include point and did
   * not set again. An unset reaches further than the inherited values show: it also removes a value
   * the document did not write, such as a project render option.
   */
  inheritedUnsets: Map<string, ReadonlySet<string>>;
  /**
   * Whether the render of the root keeps every include the graph follows. The render refuses includes
   * past the include assembler's limits, counted from the root, so a walk that starts in an included
   * file cannot tell which of its includes the render expands once they may be reached. Decided on an
   * upper bound: each include counts every time it is reached, with the part of the file it takes and
   * all the whole file includes, as gated where the graph first walks it.
   */
  withinIncludeLimits: boolean;
}

/** What the render spends on one file's includes, with what they include: an upper bound. */
interface IncludeCost {
  readonly expansions: number;
  readonly characters: number;
  /** The longest chain of includes below the file. */
  readonly depth: number;
  /**
   * The files above it whose includes back to them the walk found cut off as cycles. The cost holds
   * only on a path that passes through all of them; another path expands those includes in full.
   */
  readonly cutAt: ReadonlySet<string>;
}

/** What the walk has found in the files that are part of the document, or in those shown as they are. */
interface WalkRecord {
  /** The files walked, in order, each with its cost once the walk has finished it. */
  readonly files: Map<string, IncludeCost>;
  readonly edges: IncludeEdge[];
  readonly unresolved: UnresolvedInclude[];
}

const NO_CUTS: ReadonlySet<string> = new Set();
const NO_COST: IncludeCost = { expansions: 0, characters: 0, depth: 0, cutAt: NO_CUTS };

/**
 * Build the transitive include graph from a root file, recording the attributes each file
 * inherits from its ancestors.
 *
 * Cycle-guarded (a file is visited once), so a recursive include (file a includes file b which
 * includes file a) terminates instead of looping. Each edge carries the `leveloffset=` declared
 * on its include. Attribute values accumulate in document order across the whole walk: a child
 * include is resolved against the attributes known when its directive is reached, so a parent's
 * header attributes are in scope but attributes the parent defines after the include are not.
 *
 * An include in a listing, literal or passthrough block is followed too, as Asciidoctor expands it there.
 * What it brings is text: it sets and inherits nothing, and only the includes of an AsciiDoc file are
 * read, against the attributes in effect at the block. A file reached both ways counts as part of the document.
 *
 * @param rootFileId - The main/current file id.
 * @param readContent - Returns a file's content, or null if unavailable.
 * @param resolveInclude - Resolves an include target (from a file) to a file id, or null.
 *   SECURITY (Constitution IX): include `target`s are user-controlled, so this callback
 *   MUST sandbox them via `resolveSandboxedPath` (the web symbol index does) — this pure
 *   model deliberately performs no filesystem access and cannot confine paths itself.
 * @param seedAttributes - Attribute state in effect at the root but not written in source (the
 *   render intrinsics, e.g. `backend-html5`). It seeds the conditional-GATING scope only — so an
 *   `ifdef::backend-html5[]include::…]` resolves active here exactly as the preview assembler gates
 *   it — and is NOT folded into the returned inherited attribute values. Defaults to ∅.
 * @returns The {@link IncludeGraphResult}.
 */
export function buildIncludeGraphWithInheritance(
  rootFileId: string,
  readContent: (fileId: string) => string | null,
  resolveInclude: (fromFileId: string, target: string) => string | null,
  seedAttributes?: ReadonlyMap<string, string>,
): IncludeGraphResult {
  const inheritedAttributes = new Map<string, ReadonlyMap<string, string>>();
  // Accumulates attribute definitions in document order across the descent so a child include
  // can use an attribute a parent defined above it (later definition wins, soft-set/unset
  // precedence applied by applyAttributeEvent).
  const attributes = new Map<string, string>();
  // The names unset in document order so far and not set again since.
  const unsets = new Set<string>();
  const inheritedUnsets = new Map<string, ReadonlySet<string>>();
  // The scope used ONLY to evaluate conditional gating: the document-order attributes over the gating
  // seed, with what the documents unset hidden and the doctype flags following the doctype. Kept
  // separate from `attributes` so the render intrinsics never leak into the inherited values returned.
  const conditionScope = gatingScope(seedAttributes ?? new Map(), attributes, unsets);

  // A file shown in a listing is read another way than one that is part of the document, so the two are
  // walked apart.
  const documentWalk: WalkRecord = { files: new Map(), edges: [], unresolved: [] };
  const verbatimWalk: WalkRecord = { files: new Map(), edges: [], unresolved: [] };
  // The files being walked: the chain of includes from the root to the current file.
  const chain = new Set<string>();
  // The files first read where a paragraph goes on into them, so that their first entries were text. Where one is
  // included at another place, it is read again with the files it includes, once per place.
  const goesOnWithText = new Set<string>();
  const readAgain = new Set<string>();
  // Whether a file was reached again on a path its cost does not hold for, so the bound is unknown.
  let unbounded = false;
  // The size of each part an include takes, by file and attribute list: null for a file it cannot read.
  const partSizes = new Map<string, number | null>();
  const partSize = (fileId: string, attributeList: string): number | null => {
    const key = `${fileId}\n${attributeList}`;
    if (partSizes.has(key)) return partSizes.get(key) ?? null;
    const content = readContent(fileId);
    const size = content === null ? null : selectIncludedPart(content, attributeList).text.length;
    partSizes.set(key, size);
    return size;
  };

  const walk = (fileId: string, isVerbatim: boolean, start: LinePlace, isParentReadAgain = false): IncludeCost => {
    const { files, edges, unresolved } = isVerbatim ? verbatimWalk : documentWalk;
    const known = files.get(fileId);
    const isReadAgain = !isVerbatim && known !== undefined && !readAgain.has(`${fileId}\n${start}`)
      && (isParentReadAgain || (goesOnWithText.has(fileId) && start !== 'text'));
    if (known !== undefined && !isReadAgain) {
      if ([...known.cutAt].some((ancestor) => !chain.has(ancestor))) unbounded = true;
      return known;
    }
    if (isReadAgain) readAgain.add(`${fileId}\n${start}`);
    else if (!isVerbatim && start === 'text') goesOnWithText.add(fileId);
    files.set(fileId, NO_COST);
    chain.add(fileId);
    // Snapshot what this file inherits from its ancestors, before its own definitions apply. The
    // running `attributes` map keeps `leveloffset` for conditional gating, but the RETURNED snapshot is
    // a value map for consumers, so the reserved offset is stripped from it.
    if (!isVerbatim && !isReadAgain) {
      inheritedAttributes.set(fileId, stripReservedAttributes(new Map(attributes)));
      inheritedUnsets.set(fileId, new Set(unsets));
    }

    const content = readContent(fileId);
    if (content === null) {
      chain.delete(fileId);
      return NO_COST;
    }
    let expansions = 0;
    let characters = 0;
    let depth = 0;
    const cutAt = new Set<string>();

    // Per-file region stack (the shared gating authority) — an include is walked only when every
    // enclosing region is active, mirroring the assembler/effectiveLevelOffset so attribute
    // inheritance agrees with what the preview renders. File-local: an unbalanced if/endif in one
    // file cannot gate another.
    const regions = new ConditionalRegionStack();
    for (const event of documentOrderEvents(content, { regions, isVerbatim, firstPlace: start })) {
      if (event.kind === 'region-open') {
        regions.open(event.line, conditionScope);
        continue;
      }
      if (event.kind === 'region-close') {
        regions.close();
        continue;
      }
      if (event.kind === 'attribute' || event.kind === 'inline-set') {
        // A region the render skips sets and unsets nothing: Asciidoctor never reads its lines, and
        // nothing it would include is walked either.
        if (!regions.isActive()) continue;
        // Apply set/unset/inline-set in document order, resolving nested `{ref}`s in the value
        // against the attributes defined so far, so an inherited value like `:full: {first} Doe` is
        // stored — and inherited — fully expanded (Asciidoctor resolves it at definition time). A
        // forward reference stays verbatim.
        applyAttributeEvent(event, attributes);
        if (attributes.has(event.name)) unsets.delete(event.name);
        else if (event.value === null) unsets.add(event.name);
        continue;
      }
      // An include inside an inactive conditional branch is gated off: it is not part of the rendered
      // document, so it contributes no edge, node, or inherited scope.
      if (!regions.isActive()) continue;
      const match = event.match;
      const rawTarget = match[1].trim();
      const range = rangeOf(match);
      const shown = event.verbatim ? { verbatim: true } : {};
      const target = substitutePathAttributes(rawTarget, attributes);
      const resolved = resolveInclude(fileId, target);
      if (resolved === null) {
        if (isReadAgain && unresolved.some((include) => include.fromFile === fileId && include.range.from === range.from)) continue;
        unresolved.push({ fromFile: fileId, target: rawTarget, range, ...shown });
        continue;
      }
      const included = includedLines(event.place, match[2]);
      const isListed = isReadAgain && edges.some((edge) => edge.from === fileId && edge.to === resolved && edge.includeDirectiveRange.from === range.from);
      if (!isListed) edges.push({ from: fileId, to: resolved, includeDirectiveRange: range, leveloffset: included.offset, ...shown });
      // A file still being walked is an ancestor: the render refuses that include as a cycle, and it
      // costs nothing, on a path through that ancestor.
      if (chain.has(resolved)) {
        cutAt.add(resolved);
        continue;
      }
      // Source code shown in a listing holds nothing to read.
      const isCode = event.verbatim === true && !holdsDirectives(target);
      if (isCode) verbatimWalk.files.set(resolved, NO_COST);
      const below = isCode ? NO_COST : walk(resolved, event.verbatim === true, included.start, isReadAgain);
      // The render expands only a file it can read; a missing one costs nothing. It counts the part the
      // include takes, while what that part includes is bounded by what the whole file includes.
      const size = partSize(resolved, match[2]);
      if (size === null) continue;
      expansions += 1 + below.expansions;
      characters += size + below.characters;
      depth = Math.max(depth, 1 + below.depth);
      for (const ancestor of below.cutAt) cutAt.add(ancestor);
    }
    chain.delete(fileId);
    cutAt.delete(fileId);
    const cost = { expansions, characters, depth, cutAt };
    files.set(fileId, cost);
    return cost;
  };

  const cost = walk(rootFileId, false, 'start');
  const withinIncludeLimits = !unbounded
    && cost.expansions <= MAX_INCLUDE_EXPANSIONS
    && cost.characters <= MAX_INCLUDED_CHARACTERS
    && cost.depth <= MAX_INCLUDE_DEPTH;
  return { tree: treeOf(rootFileId, documentWalk, verbatimWalk), inheritedAttributes, inheritedUnsets, withinIncludeLimits };
}

/**
 * The graph the two walks found. A file both of them read is part of the document, so its directives are
 * reported as the document reads them, once.
 */
function treeOf(rootFileId: string, inDocument: WalkRecord, shown: WalkRecord): DocumentTree {
  const verbatimNodes = [...shown.files.keys()].filter((fileId) => !inDocument.files.has(fileId));
  return {
    rootFileId,
    nodes: [...inDocument.files.keys(), ...verbatimNodes],
    verbatimNodes,
    edges: [...inDocument.edges, ...shown.edges.filter((edge) => !inDocument.files.has(edge.from))],
    unresolved: [...inDocument.unresolved, ...shown.unresolved.filter((include) => !inDocument.files.has(include.fromFile))],
  };
}

/**
 * Build the transitive include graph from a root file (see {@link buildIncludeGraphWithInheritance}
 * for the cycle-guard and attribute-scoping rules). Convenience wrapper for callers that only need
 * the graph and not the per-file inherited attributes.
 *
 * @param rootFileId - The main/current file id.
 * @param readContent - Returns a file's content, or null if unavailable.
 * @param resolveInclude - Resolves an include target (from a file) to a file id, or null.
 * @param seedAttributes - Attribute state in effect at the root but not written in source (the
 *   render intrinsics). It seeds the conditional-GATING scope so this walk discovers the same nodes the
 *   symbol index, effective-offset walk, and preview render do — an `ifdef::backend-html5[]` include is
 *   walked, not dropped. Defaults to ∅.
 * @returns The transitive {@link DocumentTree}.
 */
export function buildIncludeGraph(
  rootFileId: string,
  readContent: (fileId: string) => string | null,
  resolveInclude: (fromFileId: string, target: string) => string | null,
  seedAttributes?: ReadonlyMap<string, string>,
): DocumentTree {
  return buildIncludeGraphWithInheritance(rootFileId, readContent, resolveInclude, seedAttributes).tree;
}
