/**
 * High-level attribute queries built on the document-order engine and the include graph — the public
 * answers to "what attributes are in scope for this file/line" and "what does this `{ref}` resolve to".
 * Everything here is LINE-AWARE and inheritance-aware: a query at a point sees only attributes defined
 * above it plus those inherited from including documents. This is the single place callers reach for
 * attribute scope; they never re-scan `:name:` lines themselves. The single copy shared by the server
 * (`@asciidocollab/domain`) and the editor (`apps/web`).
 */
import type { ResolvedAttributeScope } from '../types';
import { ATTR_REF_RE, ATTR_DEF_VALUE_RE } from './grammar';
import { verbatimRanges, isCommentStyle, isInRanges } from './text-ranges';
import { documentOrderEvents, eventsBefore, applyAttributeEvent, applyOwnAttributes, ownAttributeFold, attributeEntryValueRanges, stripReservedAttributes, RESERVED_LEVELOFFSET, type RegionDecisions, type RegionWalk, type WalkEvent } from './document-order';
import { includedLines } from './level-offset';
import { IncludedPart } from './included-part';
import { blocksDependOnRegions, LineScope } from './line-scope';
import type { LinePlace } from './paragraph-scope';
import { conditionalLineKind, ConditionalRegionStack } from '../conditional-regions';
import { substitutePathAttributes } from '../attribute-substitution';
import { buildIncludeGraphWithInheritance } from './include-graph';
import { gatingScope } from '../render-intrinsics';
import { MAX_INCLUDE_DEPTH, MAX_INCLUDE_EXPANSIONS, MAX_INCLUDED_CHARACTERS, selectIncludedLines } from './include-selectors';

/** Options shared by the project-aware resolvers that walk the include graph from a root file. */
interface ProjectScopeArguments {
  // The configured main file, or `null` when none is set (standalone).
  rootFileId: string | null;
  // The file whose scope to resolve.
  fileId: string;
  // Returns a file's content, or null if unavailable.
  readContent: (fileId: string) => string | null;
  // Resolves an include target (from a file) to a file id, or null (MUST sandbox user targets).
  resolveInclude: (from: string, target: string) => string | null;
  // Attribute state in effect at the root but not written in source (render intrinsics). Default ∅.
  seedAttributes?: ReadonlyMap<string, string>;
}

/**
 * The attributes a file inherits at its FIRST include point from the root — the seed its own
 * definitions apply on top of — and the names its includers unset above that point. Empty for a standalone document or the root file itself (neither
 * inherits anything). Confined to active conditional branches via the include-graph gating seed.
 */
function inheritedAttributeSeed(arguments_: ProjectScopeArguments): { seed: ReadonlyMap<string, string>; unsets: ReadonlySet<string> } {
  const { rootFileId, fileId, readContent, resolveInclude, seedAttributes } = arguments_;
  if (rootFileId === null || fileId === rootFileId) return { seed: new Map(), unsets: new Set() };
  const { inheritedAttributes, inheritedUnsets } = buildIncludeGraphWithInheritance(rootFileId, readContent, resolveInclude, seedAttributes);
  return { seed: inheritedAttributes.get(fileId) ?? new Map(), unsets: inheritedUnsets.get(fileId) ?? new Set() };
}

/**
 * Extract attribute name→value definitions (`:name: value`) from a file, in
 * document order, with names downcased (Asciidoctor treats them case-insensitively).
 * Unset definitions (`:name!:`) are skipped. Used to resolve `{attr}` references in
 * include/image targets; later definitions override earlier ones when merged.
 *
 * @param content - The file's full text.
 * @returns The ordered list of attribute definitions.
 */
export function extractAttributeDefinitions(content: string): Array<{ name: string; value: string }> {
  const definitions: Array<{ name: string; value: string }> = [];
  for (const match of content.matchAll(ATTR_DEF_VALUE_RE)) {
    // ATTR_DEF_VALUE_RE captures the raw line tail; trim surrounding spaces/tabs (only — a trailing
    // `\r` from CRLF files is intentionally kept). Done with an index walk rather than
    // `/^[ \t]+/`/`/[ \t]+$/` replaces: the trailing anchored trim is quadratic on all-whitespace
    // input (ReDoS), whereas this is linear and behaviour-identical (a final `\r` blocks the
    // trailing walk, so spaces before it and the `\r` are preserved, exactly as `$` did).
    const raw = match[2];
    let start = 0;
    let end = raw.length;
    while (start < end && (raw[start] === ' ' || raw[start] === '\t')) start++;
    while (end > start && (raw[end - 1] === ' ' || raw[end - 1] === '\t')) end--;
    definitions.push({ name: match[1].toLowerCase(), value: raw.slice(start, end) });
  }
  return definitions;
}

/**
 * The file's OWN net attribute scope (lowercase name → value) after applying every attribute event
 * in document order: `:name: value` entries, inline `{set:name:value}` assignments, prefix/suffix
 * unsets, soft-set defaults, and wrapped values — with nested `{ref}`s expanded against the values
 * defined so far (Asciidoctor's definition-time resolution).
 *
 * Unlike {@link extractAttributeDefinitions} (a `:name:`-only ordered list used for raw path
 * substitution), this is the authoritative own-file contribution for the symbol index's project-wide
 * `attributes` view and the own-part of `effectiveAttributes` — so a `{set:}`-defined attribute is
 * recognized in the editor exactly like a `:name:` entry. It reuses the SAME document-order
 * model as the include-graph inheritance walk, keeping a file's own definitions consistent with what
 * its children inherit. No inherited seed applies here (own scope only).
 *
 * @param content - The file's full text.
 * @param start - The attributes in effect at the top of the file. They decide which single-line
 *   conditionals count and are not part of the result. Defaults to none. With null,
 *   none counts: a render that starts the file with the result reads them itself.
 * @param document - What the render starts the file from and includes, to decide which block fences in a
 *   conditional region it reads. Without it every one counts.
 * @returns The file's own attribute map (lowercase name → value); empty when none.
 */
export function extractOwnAttributes(content: string, start?: ReadonlyMap<string, string> | null, document?: DocumentStartAttributes): ReadonlyMap<string, string> {
  return stripReservedAttributes(applyOwnAttributes(content, new Map(), start, renderedRegions(content, document)));
}

/**
 * Where a file that sets or unsets an attribute in a single-line conditional does so for each name. What
 * such a line gives, and every value written with it, can depend on what the file starts from or includes,
 * so {@link extractOwnAttributes} cannot tell. The value is the one in the scope at the last position given
 * here that the render reads.
 *
 * @param content - The file's full text.
 * @param document - What the render starts the file from and includes, as {@link extractOwnAttributes} takes it.
 * @returns For each name (lowercase), the positions just past everything that sets or unsets it, in order.
 *   Empty for a file without such a conditional.
 */
export function conditionalAttributePositions(content: string, document?: DocumentStartAttributes): ReadonlyMap<string, readonly number[]> {
  const positions = new Map<string, number[]>();
  let isInLine = false;
  let isConditional = false;
  const render = renderedRegions(content, document);
  for (const event of documentOrderEvents(content, { regions: render })) {
    render?.apply(event);
    if (event.kind === 'region-open') isInLine = event.isLine === true;
    if (event.kind === 'region-close') isInLine = false;
    if (event.kind !== 'attribute' && event.kind !== 'inline-set') continue;
    if (isInLine) isConditional = true;
    // A position in a conditional line the render skips would see what the line sets, so it goes below.
    const lineEnd = content.indexOf('\n', event.pos);
    const position = isInLine ? (lineEnd === -1 ? content.length : lineEnd) : event.pos + 1;
    positions.set(event.name, [...(positions.get(event.name) ?? []), position]);
  }
  return isConditional ? positions : new Map();
}

/** A `{name}` attribute reference resolved to its value, with the reference's character range. */
export interface ResolvedAttributeReference {
  /** Document offset of the `{`. */
  from: number;
  /** Document offset just past the `}`. */
  to: number;
  /** The value the reference resolves to, in scope at the reference's position. */
  value: string;
}

/**
 * Resolve every `{name}` attribute reference in a file to the value in scope AT that reference's
 * position, using the SAME document-order attribute machinery as scope/inheritance resolution
 * ({@link documentOrderEvents} + {@link applyAttributeEvent}) — never a parallel regex scan of
 * `:name:` lines. Definitions apply LINE-AWARE: a reference sees only attributes set above it, plus
 * the inherited `seed`. References inside verbatim/comment blocks, and inside an attribute entry's own
 * value span (there the `{ref}` is expanded into the stored value, not folded standalone), are not
 * resolved. Inline `{set:}` / unset / soft-set precedence and `\`-wrapped values are all honored, and
 * a `{set:}` to the LEFT of a reference on the same line defines it in time (column order). Forward or
 * unknown references are omitted. Attribute names are case-insensitive.
 *
 * @param content - The file's full text.
 * @param seed - Attributes inherited from including documents (name → value); case-insensitive keys.
 * @param start - The attributes in effect at the top of the file, the renderer's own included. They only
 *   decide which single-line conditionals count. Defaults to none.
 * @returns The resolved references in document order.
 */
export function resolveAttributeReferences(
  content: string,
  seed: ReadonlyMap<string, string> = new Map(),
  start?: ReadonlyMap<string, string>,
): ResolvedAttributeReference[] {
  const attributes = new Map<string, string>();
  for (const [name, value] of seed) attributes.set(name.toLowerCase(), value);

  const verbatim = verbatimRanges(content);
  const valueSpans = attributeEntryValueRanges(content);
  const applyBefore = eventsBefore(documentOrderEvents(content), ownAttributeFold(attributes, start));

  // Reference tokens, excluding those in verbatim/comment blocks or inside an attribute entry's own
  // value span (a `{ref}` there is substituted into the stored value by applyAttributeEvent).
  const references: Array<{ pos: number; length: number; name: string }> = [];
  for (const match of content.matchAll(ATTR_REF_RE)) {
    const pos = match.index ?? 0;
    if (isInRanges(pos, verbatim) || isInRanges(pos, valueSpans)) continue;
    references.push({ pos, length: match[0].length, name: match[1].toLowerCase() });
  }

  // Walk references in document order, folding in every definition event at or before each reference
  // so it resolves against exactly the attribute state established above it.
  const resolved: ResolvedAttributeReference[] = [];
  for (const reference of references) {
    applyBefore(reference.pos + 1);
    // `leveloffset` is retained in the map for gating but its raw string is not a resolvable value —
    // do not resolve `{leveloffset}` to it (the real offset is owned by level-offset.ts).
    if (reference.name === RESERVED_LEVELOFFSET) continue;
    const value = attributes.get(reference.name);
    if (value === undefined) continue;
    resolved.push({ from: reference.pos, to: reference.pos + reference.length, value });
  }
  return resolved;
}

/**
 * Resolve the effective attribute scope for a file given the project main file (`rootFileId`).
 *
 * - `rootFileId === null` ⇒ standalone scope (origin `standalone`): only the file's own attributes
 * resolve, with no inherited context.
 * - `fileId === rootFileId` ⇒ root scope (origin `root`): the main file's own attributes.
 * - otherwise ⇒ inherited scope (origin `inherited`): the attributes the file inherits at its
 * FIRST include point from the root, with the file's own definitions applied on top.
 *   A file unreachable from the root inherits nothing.
 *
 * What the file sets in a single-line conditional is left out: the preview starts the file with these
 * values, and with a default in them (`ifndef::name[:name: x]`) the file would find the name already set.
 *
 * Cycle/depth-safe via the include-graph guard. Unset (`:!name:`), inline `{set:}`, wrapping values,
 * and soft-set precedence are all honored.
 *
 * @param args.rootFileId - The configured main file, or `null` when none is set (standalone).
 * @param args.fileId - The file whose scope to resolve.
 * @param args.readContent - Returns a file's content, or null if unavailable.
 * @param args.resolveInclude - Resolves an include target (from a file) to a file id, or null
 *   (MUST sandbox user-controlled targets).
 * @param args.seedAttributes - Attribute state in effect at the root but not written in source (the
 *   render intrinsics). Seeds the conditional-GATING scope only (not the returned values) so a file
 *   reachable only through an inactive branch inherits nothing, matching the preview. Defaults to ∅.
 * @returns The {@link ResolvedAttributeScope} (values as a ReadonlyMap).
 */
export function resolveAttributeScope(arguments_: ProjectScopeArguments): ResolvedAttributeScope {
  const { rootFileId, fileId, readContent, resolveInclude, seedAttributes } = arguments_;
  const content = readContent(fileId);
  const origin = rootFileId === null ? 'standalone' : (fileId === rootFileId ? 'root' : 'inherited');
  const { seed, unsets } = inheritedAttributeSeed(arguments_);
  const start = { inherited: seed, inheritedUnsets: unsets, includes: { fileId, readContent, resolveInclude, seedAttributes } };
  const values = stripReservedAttributes(content === null ? new Map(seed) : applyOwnAttributes(content, seed, null, renderedRegions(content, start)));
  return { fileId, values, origin };
}

/** How a scope reads the files a document includes, for {@link resolveRenderedAttributeScopesAt}. */
export interface IncludedFileReader {
  /** The file the positions belong to: include targets resolve from it, and it is never read again. */
  readonly fileId: string;
  /**
   * Returns a file's content, or null if unavailable.
   *
   * @param fileId - The file to read.
   */
  readonly readContent: (fileId: string) => string | null;
  /**
   * Resolves an include target to a file id, or null; it must sandbox the target.
   *
   * @param fromFileId - The file that holds the include.
   * @param target - The target, with its attributes replaced.
   */
  readonly resolveInclude: (fromFileId: string, target: string) => string | null;
  /** Attributes the renderer sets outside the source, used only to decide conditional regions. */
  readonly seedAttributes?: ReadonlyMap<string, string>;
  /**
   * The included files already parsed, to share with other scopes of the same files, so a caller that
   * asks for many files parses each part once; a fresh one per call when absent. Each scope still has
   * its own include budget.
   */
  readonly parsedParts?: IncludedPartsCache;
  /**
   * The render of the main file may refuse includes for its limits before or within this file, as a
   * graph's `withinIncludeLimits` tells. Those limits count from the main file, so the walk cannot tell
   * which includes the render expands, and a scope below an include the render shows is incomplete.
   */
  readonly renderMayDropIncludes?: boolean;
}

/**
 * How many events of included parts one walk replays at most. An include whose part would take the walk
 * past it is not expanded, so a file that includes a large part thousands of times costs a bounded
 * amount of work, as the include assembler's expansion limit bounds the render.
 */
export const MAX_INCLUDED_EVENTS = 100_000;

/**
 * The document-order events of the parts of files includes take, parsed once and shared by the
 * scopes of one task, with an optional work budget those scopes share. The files must not change
 * while it is in use.
 */
export class IncludedPartsCache {
  private readonly parts = new Map<string, IncludedPart>();

  /**
   * The files whose reading the budget could not cover. Reading costs the whole file whatever part an
   * include takes, and the budget only shrinks, so no part of them is read again.
   */
  private readonly refused = new Set<string>();

  /**
   * @param budget - How many lines of included files all the walks sharing this cache may read, plus
   *   included events they may replay, between them; once spent, they expand no further include. Unlimited by default: each walk still has
   *   its own {@link MAX_INCLUDED_EVENTS}.
   */
  constructor(private budget: number = Number.POSITIVE_INFINITY) {}

  /**
   * Takes `units` from the shared budget when it holds that many.
   *
   * @param units - How many lines a walk is about to read or included events it is about to replay.
   * @returns Whether the budget covered them; when false nothing was taken.
   */
  spend(units: number): boolean {
    if (units > this.budget) return false;
    this.budget -= units;
    return true;
  }

  /**
   * The document-order events of the part of a file an include takes, parsed on first use. Reading a
   * part costs a unit of the budget per line of its file, whatever it sets: otherwise many `lines=` or
   * `tag=` selections of one large file would each parse it again for free.
   *
   * @param fileId - Which file the include names, as `read` knows it.
   * @param attributeList - The include directive's attribute list, which may select lines or tags.
   * @param start - Where the first line the include brings stands.
   * @param read - Returns the file's content, or null if unavailable.
   * @returns The part, null for a file that cannot be read, or `refused` when the
   *   budget cannot cover reading the part.
   */
  partOf(fileId: string, attributeList: string, start: LinePlace, read: (fileId: string) => string | null): IncludedPart | null | 'refused' {
    const key = `${fileId}\n${attributeList}\n${start}`;
    const known = this.parts.get(key);
    if (known !== undefined) return known;
    if (this.refused.has(fileId)) return 'refused';
    const content = read(fileId);
    if (content === null) return null;
    if (!this.spend(lineCount(content))) {
      this.refused.add(fileId);
      return 'refused';
    }
    const text = selectIncludedLines(content, attributeList);
    const part = new IncludedPart(text, start);
    this.parts.set(key, part);
    return part;
  }
}

/** How many lines `content` has, counting a last line without a line break. */
function lineCount(content: string): number {
  let lines = content.length > 0 && !content.endsWith('\n') ? 1 : 0;
  for (let index = content.indexOf('\n'); index !== -1; index = content.indexOf('\n', index + 1)) lines += 1;
  return lines;
}

/** The walk of one file: its step, and the end of the file. */
interface FileFold extends RegionDecisions {
  /**
   * Folds one document-order event of the file into the walk's attributes.
   *
   * @param event - The file's next event, in document order.
   */
  readonly apply: (event: WalkEvent) => void;
  /** Ends what the file left open: a region the render leaves out ends with the file. */
  readonly finish: () => void;
}

/** A walk's step, and whether it has applied every include so far. */
interface AttributeFold extends Pick<RegionWalk, 'apply'> {
  /** False once an include was left out because the walk's work budget could not cover it, or the render may have left out one the walk followed. */
  readonly complete: () => boolean;
}

/**
 * A step that folds one document-order event into `attributes`. With `includes`, an include applies
 * what the part of the file it takes sets, every time it is included, within the limits the include
 * assembler sets. A conditional region the render leaves out still applies inside itself, so a
 * position within it (an image only the PDF shows, say) sees what the region sets and includes; at its
 * `endif` the values return to what they were before it opened, as the render never saw them.
 */
function attributeFolder(
  attributes: Map<string, string>,
  includes: IncludedFileReader | undefined,
  unsets: Set<string>,
): AttributeFold {
  if (includes === undefined) return { apply: ownAttributeFold(attributes), complete: () => true };
  const parsedParts = includes.parsedParts ?? new IncludedPartsCache();
  const seed = includes.seedAttributes ?? new Map<string, string>();
  // Expansions of includes the render expands, which share its limit, and of includes inside a region
  // it skips, which the walk follows only for positions in that region and so limits on its own.
  let renderedExpansions = 0;
  let renderedCharacters = 0;
  let skippedExpansions = 0;
  let replayed = 0;
  // Whether an include was left out for want of budget, or one the render shows may have been dropped by
  // the render's limits: the scopes after it may then be wrong.
  let unaffordable = false;
  // The same, for an include left out inside a region the render skips: only the scopes up to the end
  // of the outermost such region may be wrong, as its `endif` restores what it set.
  let unaffordableInSkipped = false;
  // One undo journal per open region the render leaves out (its outermost, per file): each change
  // records the value from before the region, so its `endif` restores just what changed inside it.
  const journals: Array<Map<string, { readonly value: string | undefined; readonly unset: boolean }>> = [];
  const change = (name: string, apply: () => void): void => {
    for (const journal of journals) {
      if (!journal.has(name)) journal.set(name, { value: attributes.get(name), unset: unsets.has(name) });
    }
    apply();
  };
  const conditionScope = gatingScope(seed, attributes, unsets);
  const folderFor = (ancestors: readonly string[], fileId: string, rendered: boolean): FileFold => {
    const regions = new ConditionalRegionStack();
    const chain = [...ancestors, fileId];
    // How many regions are open, and the journal of the outermost one the render leaves out.
    let depth = 0;
    let undo: { readonly depth: number; readonly journal: (typeof journals)[number] } | null = null;
    // Ends the outermost region the render leaves out: every value changed inside it returns to what it
    // was before it opened, as the render never saw them.
    const closeSkippedRegion = (): void => {
      if (undo === null) return;
      const { journal } = undo;
      journals.splice(journals.indexOf(journal), 1);
      if (journals.length === 0) unaffordableInSkipped = false;
      for (const [name, before] of journal) {
        change(name, () => {
          if (before.value === undefined) attributes.delete(name);
          else attributes.set(name, before.value);
          if (before.unset) unsets.add(name);
          else unsets.delete(name);
        });
      }
      undo = null;
    };
    // Regions are file-local, as the include assembler keeps them: one a file leaves open ends with it.
    const finish = closeSkippedRegion;
    const apply = (event: WalkEvent): void => {
      if (event.kind === 'region-open') {
        const wasActive = regions.isActive();
        regions.open(event.line, conditionScope);
        depth += 1;
        if (wasActive && !regions.isActive()) {
          undo = { depth, journal: new Map() };
          journals.push(undo.journal);
        }
        return;
      }
      if (event.kind === 'region-close') {
        if (undo !== null && undo.depth === depth) closeSkippedRegion();
        regions.close();
        depth = Math.max(0, depth - 1);
        return;
      }
      if (event.kind === 'attribute' || event.kind === 'inline-set') {
        change(event.name, () => {
          applyAttributeEvent(event, attributes);
          if (attributes.has(event.name)) unsets.delete(event.name);
          else if (event.value === null) unsets.add(event.name);
        });
        return;
      }
      // In a listing, literal or passthrough block an include brings text, which sets nothing.
      if (event.verbatim) return;
      // The depth limit and the limits on rendered includes' expansions and characters are the include
      // assembler's own. The walk counts from the file rather than the main file, so once it reaches them
      // the render has too: it drops the include as well, and the scope stays the one it renders with.
      // The render may reach them first, so where the reader says it may, a shown include leaves the
      // walk incomplete. The limit on includes in skipped regions and the work budget are the walk's own:
      // an include they cut off leaves it incomplete.
      if (chain.length > MAX_INCLUDE_DEPTH) return;
      const includedId = includes.resolveInclude(fileId, substitutePathAttributes(event.match[1].trim(), attributes));
      if (includedId === null || chain.includes(includedId)) return;
      const shown = rendered && regions.isActive();
      if (shown && renderedExpansions >= MAX_INCLUDE_EXPANSIONS) return;
      const cutOff = (): void => {
        if (shown) unaffordable = true;
        else unaffordableInSkipped = true;
      };
      if (!shown && skippedExpansions >= MAX_INCLUDE_EXPANSIONS) {
        cutOff();
        return;
      }
      const part = parsedParts.partOf(includedId, event.match[2], includedLines(event.place, event.match[2]).start, includes.readContent);
      // The render expands no file it cannot read, and counts none against its limits.
      if (part === null) return;
      if (shown && includes.renderMayDropIncludes === true) unaffordable = true;
      // Nor one that would take its included characters past their limit: it drops that include too.
      if (part !== 'refused' && shown && renderedCharacters + part.characters > MAX_INCLUDED_CHARACTERS) return;
      const affords = (units: number): boolean => {
        const isAfforded = replayed + units <= MAX_INCLUDED_EVENTS && parsedParts.spend(units);
        if (isAfforded) replayed += units;
        else cutOff();
        return isAfforded;
      };
      if (part === 'refused') {
        cutOff();
        return;
      }
      if (!affords(part.cost())) return;
      if (shown) {
        renderedExpansions += 1;
        renderedCharacters += part.characters;
      } else {
        skippedExpansions += 1;
      }
      const included = folderFor(chain, includedId, shown);
      for (const inner of part.replay(included, () => affords(part.lines))) included.apply(inner);
      included.finish();
    };
    return { apply, finish, isActive: () => regions.isActive() };
  };
  return { apply: folderFor([], includes.fileId, true).apply, complete: () => !unaffordable && !unaffordableInSkipped };
}

/**
 * The attribute scope in effect at each of several positions in one file, in a single document-order
 * pass. A position sees the `seed` (what the file inherits) plus every definition that starts before
 * it, so an `:imagesdir:` changed halfway through a file applies only to the macros below the change,
 * as Asciidoctor applies it.
 *
 * @param content - The file's full text.
 * @param positions - Character offsets into `content`, in any order.
 * @param seed - Attributes in effect before the file's first line (lowercase name → value).
 * @param includes - Reads the files this one includes, so a value an included file sets applies below
 *   its include; without it only the file's own lines count.
 * @returns One attribute map per position, in the order of `positions`.
 */
export function resolveAttributeScopesAt(
  content: string,
  positions: readonly number[],
  seed: ReadonlyMap<string, string> = new Map(),
  includes?: IncludedFileReader,
): Array<ReadonlyMap<string, string>> {
  return scopesAt(content, positions, seed, includes, new Set());
}

/** {@link resolveAttributeScopesAt}, starting with the names the file's includers unset. */
function scopesAt(
  content: string,
  positions: readonly number[],
  seed: ReadonlyMap<string, string>,
  includes: IncludedFileReader | undefined,
  unsets: Set<string>,
): Array<ReadonlyMap<string, string>> {
  return positionsAt(content, positions, seed, includes, unsets).map(({ scope }) => scope);
}

/** {@link attributeFolder}, also deciding the file's own regions, so a position knows whether it is shown. */
function regionWalk(attributes: Map<string, string>, includes: IncludedFileReader | undefined, unsets: Set<string>): RegionWalk & AttributeFold {
  const fold = attributeFolder(attributes, includes, unsets);
  const regions = new ConditionalRegionStack();
  const conditionScope = gatingScope(includes?.seedAttributes ?? new Map(), attributes, unsets);
  const apply = (event: WalkEvent): void => {
    if (event.kind === 'region-open') regions.open(event.line, conditionScope);
    else if (event.kind === 'region-close') regions.close();
    fold.apply(event);
  };
  return { apply, isActive: () => regions.isActive(), complete: fold.complete };
}

/** {@link scopesAt}, also telling whether the render shows each position. */
function positionsAt(
  content: string,
  positions: readonly number[],
  seed: ReadonlyMap<string, string>,
  includes: IncludedFileReader | undefined,
  unsets: Set<string>,
): RenderedPosition[] {
  const attributes = new Map<string, string>();
  for (const [name, value] of seed) attributes.set(name.toLowerCase(), value);
  const walk = regionWalk(attributes, includes, unsets);
  const order = positions.map((position, index) => ({ position, index })).toSorted((a, b) => a.position - b.position);
  const results: RenderedPosition[] = Array.from({ length: positions.length }, () => ({ scope: new Map(), rendered: true, complete: true }));
  const applyBefore = eventsBefore(documentOrderEvents(content, { regions: includes === undefined ? undefined : walk }), walk.apply);
  for (const { position, index } of order) {
    applyBefore(position);
    results[index] = { scope: stripReservedAttributes(attributes), rendered: walk.isActive(), complete: walk.complete() };
  }
  return results;
}

/** What a document starts from before its own first line, for {@link resolveRenderedAttributeScopesAt}. */
export interface DocumentStartAttributes {
  /**
   * The project's render options as attribute values (lowercase name → value, without the `@`
   * soft-default marker): the defaults every document line and every includer replaces.
   */
  readonly projectDefaults?: ReadonlyMap<string, string>;
  /**
   * What the files that include this one set above the include point (lowercase name → value), as
   * `buildIncludeGraphWithInheritance` reports it for the include point the walk reaches first.
   */
  readonly inherited?: ReadonlyMap<string, string>;
  /**
   * The names the includers unset above the include point (lowercase), as
   * `buildIncludeGraphWithInheritance` reports them: a project default of that name no longer applies,
   * as Asciidoctor lets a document unset an option that ends in the soft-default `@`.
   */
  readonly inheritedUnsets?: ReadonlySet<string>;
  /** Reads the files the document includes, so what they set applies below each include. */
  readonly includes?: IncludedFileReader;
}

/**
 * The attributes Asciidoctor renders each position of a file with: the project's render options, then
 * what the main file and the includers set above the include point, then the file's own lines above
 * the position and, when `includes` is given, the files those lines include. This is the one
 * composition every reader of an `image::` target uses (the editor's navigation, completion and drop,
 * the PDF asset scan, the server's rename rewrite), so they resolve the target against the same
 * `imagesdir` the preview renders it with.
 *
 * @param content - The file's full text.
 * @param positions - Character offsets into `content`, in any order.
 * @param start - The project defaults and the inherited attributes the file starts from.
 * @returns One attribute map per position, in the order of `positions`.
 */
export function resolveRenderedAttributeScopesAt(
  content: string,
  positions: readonly number[],
  start: DocumentStartAttributes,
): Array<ReadonlyMap<string, string>> {
  const { seed, unsets } = documentStart(start);
  return scopesAt(content, positions, seed, start.includes, unsets);
}

/** The attributes a position is rendered with, and whether the render shows it at all. */
export interface RenderedPosition {
  /** The attributes in effect at the position, as {@link resolveRenderedAttributeScopesAt} gives them. */
  readonly scope: ReadonlyMap<string, string>;
  /** False when a conditional region of the file the render leaves out holds the position. */
  readonly rendered: boolean;
  /**
   * False when the walk left out an include above the position because its work budget could not
   * cover it, so `scope` may lack what that include sets.
   */
  readonly complete: boolean;
}

/**
 * {@link resolveRenderedAttributeScopesAt}, with whether the render shows each position: a caller that
 * asks several renders about one macro can then ignore the renders that never show it.
 *
 * @param content - The file's full text.
 * @param positions - Character offsets into `content`, in any order.
 * @param start - The project defaults and the inherited attributes the file starts from.
 * @returns One entry per position, in the order of `positions`.
 */
export function resolveRenderedPositionsAt(
  content: string,
  positions: readonly number[],
  start: DocumentStartAttributes,
): RenderedPosition[] {
  const { seed, unsets } = documentStart(start);
  return positionsAt(content, positions, seed, start.includes, unsets);
}

/**
 * A walk that decides the conditional regions of a file as the render does, through what its includes set.
 * There is none where nothing says what the render includes, or where the blocks of the file are the same
 * whichever regions it reads.
 */
function renderedRegions(content: string, start: DocumentStartAttributes | undefined): RegionWalk | undefined {
  if (start?.includes === undefined || !blocksDependOnRegions(content)) return undefined;
  const { seed, unsets } = documentStart(start);
  return regionWalk(seed, start.includes, unsets);
}

/**
 * A file's text for a reader that takes every conditional region for read, such as the one that finds its
 * symbols: where the blocks of the file depend on the regions, the lines of a listing or comment in a region
 * the render skips are spaces, so a fence there hides nothing below its region. All else stays in place: the
 * text of skipped regions, and what a listing there includes.
 *
 * @param content - The file's full text.
 * @param start - What the file starts from, and the reader of what it includes.
 * @returns A text of the same length and lines.
 */
export function withoutSkippedBlocks(content: string, start: DocumentStartAttributes): string {
  const render = renderedRegions(content, start);
  if (render === undefined) return content;
  // Whether the render reads on after each directive, by where it starts.
  const decisions = new Map<number, boolean>();
  for (const event of documentOrderEvents(content, { regions: render })) {
    render.apply(event);
    if (event.kind === 'region-open' || event.kind === 'region-close') decisions.set(event.pos, render.isActive());
  }
  const scope = new LineScope();
  let isRead = true;
  let position = 0;
  return content.split('\n').map((line) => {
    const decided = decisions.get(position);
    position += line.length + 1;
    if (decided !== undefined && conditionalLineKind(line) !== null) {
      isRead = decided;
      scope.follow(isRead);
      scope.read(line);
      return line;
    }
    const isInclude = line.startsWith('include::') && !scope.isInComment();
    const { isLiteral } = scope.read(line, decided ?? isRead);
    return !isRead && !isInclude && (isLiteral || isCommentStyle(line)) ? ' '.repeat(line.length) : line;
  }).join('\n');
}

/** The attributes and unset names a file starts from. */
function documentStart(start: DocumentStartAttributes): { seed: Map<string, string>; unsets: Set<string> } {
  const seed = new Map<string, string>();
  for (const [name, value] of start.projectDefaults ?? []) {
    if (!start.inheritedUnsets?.has(name.toLowerCase())) seed.set(name.toLowerCase(), value);
  }
  for (const [name, value] of start.inherited ?? []) seed.set(name.toLowerCase(), value);
  return { seed, unsets: new Set(start.inheritedUnsets) };
}
