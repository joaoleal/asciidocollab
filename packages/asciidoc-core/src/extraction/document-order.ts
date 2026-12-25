/**
 * The line-aware, document-order attribute engine — the single authority for "what attributes are in
 * scope at a given point". `documentOrderEvents` turns a file into an ordered stream of attribute
 * set/unset/inline-set events, include directives, and conditional-region boundaries (attributes in
 * verbatim blocks and in the middle of a paragraph, and wrapped-value continuations, excluded); `applyAttributeEvent` folds one event into a running map
 * honouring unset / soft-set / `{ref}`-expansion precedence. Every higher-level resolver (attribute
 * scope, references, include graph, level offset) consumes THIS stream, so a `{set:}`, an unset, or a
 * wrapped value is interpreted identically everywhere. The single copy shared by the server (@asciidocollab/domain) and the editor (apps/web).
 */
import type { DocumentOrderEvent } from '../types';
import { substitutePathAttributes } from '../attribute-substitution';
import { conditionalLineKind, ConditionalRegionStack, singleLineConditional } from '../conditional-regions';
import { gatingScope } from '../render-intrinsics';
import { ATTR_ENTRY_LINE_RE, INLINE_SET_RE, INCLUDE_RE, VALUE_CONTINUATION_RE, SOFT_SET_SUFFIX } from './grammar';
import { linePlaces, type LinePlace } from './paragraph-scope';
import { verbatimRanges, directivelessRanges, isInRanges, type TextSpan } from './text-ranges';

/**
 * The one attribute whose resolved VALUE is owned exclusively by `level-offset.ts` (it is
 * position-dependent and cumulative, so the raw last-written string an attribute map holds is
 * meaningless as an offset). It is kept in the running/gating maps — so `ifdef::leveloffset[]` gates
 * exactly as real Asciidoctor, where `leveloffset` is an ordinary settable document attribute — but
 * {@link stripReservedAttributes} removes it at every boundary that hands a map to a VALUE consumer
 * (attribute scope, inherited attributes, `{ref}` resolution), so nothing can mistake the raw string
 * for the resolved offset. Lowercase, matching the downcased names {@link documentOrderEvents} emits.
 */
export const RESERVED_LEVELOFFSET = 'leveloffset';

/**
 * Return a COPY of `attributes` with the engine-reserved {@link RESERVED_LEVELOFFSET} removed — used
 * at every boundary that exposes an attribute map as resolved VALUES to a consumer. The offset itself
 * is resolved through `effectiveLevelOffset`, never read from a map.
 *
 * The parameter is a {@link ReadonlyMap} and the result is a fresh map, so this can never reach back
 * into the caller's state. That is not ceremony: the map handed here is always derived from the
 * include walk's RUNNING accumulator, which deliberately KEEPS `leveloffset` so `ifdef::leveloffset[]`
 * gates exactly as real Asciidoctor does (see {@link applyAttributeEvent}). A version that deleted in
 * place would, the first time someone passed that accumulator instead of a copy of it, silently switch
 * that gating off for the rest of the walk — a defect that shows up as a wrong heading level in an
 * unrelated file, far from the call. One small map per boundary buys that away.
 */
export function stripReservedAttributes(attributes: ReadonlyMap<string, string>): Map<string, string> {
  const values = new Map(attributes);
  values.delete(RESERVED_LEVELOFFSET);
  return values;
}

/**
 * A {@link DocumentOrderEvent} extended with the conditional REGION boundaries (`region-open` /
 * `region-close`) the include-graph and level-offset walks need to gate includes the same way the
 * assembler does. A single-line conditional is a region around its own content, marked `isLine`. An include
 * also tells where its line stands.
 */
export type WalkEvent =
  | Exclude<DocumentOrderEvent, { kind: 'include' }>
  | (Extract<DocumentOrderEvent, { kind: 'include' }> & { place: LinePlace })
  | { kind: 'region-open'; pos: number; line: string; isLine?: true }
  | { kind: 'region-close'; pos: number };

/** One attribute-entry line and the characters it occupies, as scanned by {@link attributeEntrySpans}. */
interface AttributeEntrySpan {
  /**
   * The whole entry: the `:name:` itself, the value, and every `\`-continuation line (the trailing
   * newline of the last one included). It starts at column 0, as Asciidoctor recognizes no indented form,
   * or where the content of a single-line conditional does.
   */
  readonly span: TextSpan;
  /** True for a SET entry (`:name: value`, value possibly empty), false for an unset (`:name!:`/`:!name:`). */
  readonly isSet: boolean;
}

/**
 * Scan every attribute-entry line of a file, following `\`-continuations and skipping entries inside
 * verbatim/comment blocks or a paragraph (there an attribute-looking line is text, not an entry). The single
 * place the entry-line walk lives, so the two range views below cannot drift from each other or from
 * the grammar's {@link ATTR_ENTRY_LINE_RE}.
 *
 * @param content - The file's full text.
 * @param verbatim - The already-computed verbatim/comment ranges, so callers that have them do not re-scan.
 * @returns One entry per attribute-entry line, in document order.
 */
function attributeEntrySpans(content: string, verbatim: readonly TextSpan[]): AttributeEntrySpan[] {
  const entries: AttributeEntrySpan[] = [];
  const lines = content.split('\n');
  const places = linePlaces(lines);
  let cursor = 0;
  for (let index = 0; index < lines.length; index += 1) {
    const start = cursor;
    cursor += lines[index].length + 1;
    if (places[index] === 'text' || isInRanges(start, verbatim)) continue;
    const held = singleLineConditional(lines[index]);
    const from = start + (held?.start ?? 0);
    let to = held === null ? cursor : from + held.text.length;
    const match = ATTR_ENTRY_LINE_RE.exec(held?.text ?? lines[index]);
    if (match === null) continue;
    if (match[2] === undefined) {
      // An unset (`:name!:` / `:!name:`) — a single line, with no value to continue.
      entries.push({ span: { from, to }, isSet: false });
      continue;
    }
    let raw = match[2];
    while (VALUE_CONTINUATION_RE.test(raw) && index + 1 < lines.length) {
      raw = raw.replace(VALUE_CONTINUATION_RE, '').trimEnd() + ' ' + lines[index + 1].trim();
      index += 1;
      cursor += lines[index].length + 1;
      to = cursor;
    }
    entries.push({ span: { from, to }, isSet: true });
  }
  return entries;
}

/**
 * Character spans occupied by attribute-entry VALUES (`:name: value`, including any `\`-continuation
 * lines), excluding entries inside verbatim/comment blocks. A `{set:}`/`include::` that falls inside
 * such a span is value TEXT, not a document-order directive, so body scans skip it. The caller passes
 * the already-computed verbatim ranges to avoid re-scanning.
 */
export function attributeEntryValueRanges(content: string, verbatim: readonly TextSpan[]): TextSpan[] {
  return attributeEntrySpans(content, verbatim)
    .filter((entry) => entry.isSet) // an unset carries no value, so it spans nothing a body scan may skip
    .map((entry) => entry.span);
}

/**
 * Character spans occupied by attribute ENTRIES — every form (`:name: value`, `:name!:`, `:!name:`),
 * name and value together, `\`-continuation lines included, entries inside verbatim/comment blocks
 * excluded. The superset of {@link attributeEntryValueRanges}, which sees only the entries that set a
 * value.
 *
 * This is the view a text consumer wants: an attribute entry is configuration — the name is a syntax
 * identifier and the value is overwhelmingly a token, path, version, or brand word — so the whole line
 * is markup, not writing. The editor's prose extraction masks these ranges before handing text to the
 * grammar/spell checker, which is why it must be computed HERE from the same grammar the preview and
 * resolution layers apply rather than from a second `:name:` pattern.
 *
 * @param content - The file's full text.
 * @returns The entry spans in document order (non-overlapping, ascending).
 */
export function attributeEntryLineRanges(content: string): TextSpan[] {
  return attributeEntrySpans(content, verbatimRanges(content)).map((entry) => entry.span);
}

/** An `include::` directive of a file, and whether what it brings is shown as it is. */
export interface IncludeDirective {
  /** The match of the grammar's include pattern: group 1 is the target, group 2 the attribute list. */
  readonly match: RegExpMatchArray;
  /** True inside a listing, literal or passthrough block. */
  readonly verbatim: boolean;
}

/**
 * The `include::` directives Asciidoctor's preprocessor expands in a file. It reads them before any block
 * is parsed, so one inside a listing, literal or passthrough block counts; one in a comment block does
 * not. In a block, an indented directive is a line of the sample, as it is to Asciidoctor. One that a
 * single-line conditional holds counts whether or not the condition does, and starts right at the bracket.
 *
 * @param content - The file's full text.
 * @param verbatim - The file's verbatim ranges.
 * @param directiveless - Those of them that hold no directive.
 * @returns The directives, in document order.
 */
export function includeDirectives(
  content: string,
  verbatim: readonly TextSpan[],
  directiveless: readonly TextSpan[],
): IncludeDirective[] {
  const directives: IncludeDirective[] = [];
  let cursor = 0;
  for (const line of content.split('\n')) {
    const start = cursor;
    cursor += line.length + 1;
    if (!line.includes('include::')) continue;
    const held = singleLineConditional(line);
    for (const match of (held?.text ?? line).matchAll(INCLUDE_RE)) {
      // The match tells where it stands in the file, not in the line.
      match.index += start + (held?.start ?? 0);
      if (isInRanges(match.index, directiveless)) continue;
      const inVerbatim = isInRanges(match.index, verbatim);
      if ((inVerbatim || held !== null) && !match[0].startsWith('include')) continue;
      directives.push({ match, verbatim: inVerbatim });
    }
  }
  return directives;
}

/**
 * The attribute events (entry set/unset, inline `{set:}`, wrapped values), include directives, and
 * conditional-region boundaries of a file in document (offset) order, so a walk can apply attributes
 * and resolve includes interleaved exactly as Asciidoctor does: an include — and any reference — sees
 * only the attribute state established ABOVE it, not what is defined later in the same file.
 *
 * Attribute entries are scanned line-by-line (not via the global value regex) so a wrapping value (a
 * trailing `\` continues onto the next line) is joined, a prefix/suffix unset (`:!name:` / `:name!:`)
 * becomes a `value: null` event, and a soft-set (`value@`) carries overridable-default precedence.
 * Inline `{set:name:value}` / `{set:name!}` assignments in body text become `inline-set` events at their
 * position. Include directives carry their matched directive for later expansion, marked `verbatim`
 * where the render shows what they bring as it is. A single-line conditional gives a region that holds what
 * its content sets or includes, so a walk that follows regions applies it only where the render reads it.
 *
 * @param content - The file's full text.
 * @param isVerbatim - True when the file itself is shown as it is, by an include in a listing: it then
 *   has include and region events alone.
 * @param firstPlace - Where the first line of the file stands: as the include that brings it tells, or
 *   a block's start for the main document. By default a file on its own, which says less.
 * @returns The events, in document order.
 */
export function documentOrderEvents(content: string, isVerbatim = false, firstPlace: LinePlace = 'unknown'): WalkEvent[] {
  if (isVerbatim && !content.includes('include::')) return [];
  const events: WalkEvent[] = [];

  // Verbatim/comment regions (listing/literal/passthrough/comment blocks + `//` lines): an
  // attribute-looking line or `{set:}` INSIDE one is literal sample text, so a code sample documenting
  // AsciiDoc cannot pollute scope. The preprocessor still reads the conditional and include directives
  // there, before any block is parsed, except in a comment block.
  const verbatim = isVerbatim ? [{ from: 0, to: content.length + 1 }] : verbatimRanges(content);
  const directiveless = isVerbatim ? [] : directivelessRanges(content, verbatim);

  // Attribute ENTRIES, scanned per line so wrapping continuation and unset are expressible.
  // Character ranges consumed as `\`-continuation lines of a wrapped value: a directive-looking line
  // (an `include::` or `{set:}`) that is actually the continuation of an attribute value is value
  // TEXT, not a directive, so the body scans below must skip any match that starts inside one.
  const consumed: TextSpan[] = [];
  let cursor = 0;
  const lines = content.split('\n');
  const places = isVerbatim ? [] : linePlaces(lines, firstPlace);
  const includePlaces = new Map<number, LinePlace>();
  for (let index = 0; index < lines.length; index += 1) {
    const start = cursor;
    cursor += lines[index].length + 1;
    const inVerbatim = isInRanges(start, verbatim);
    // Conditional region boundaries are document-order events too, so include-gating sees them
    // interleaved with the attribute state. A single-line `ifdef::name[text]` content form opens and
    // closes its region around its own content, so it never gates the lines below it.
    const isDirectiveless = inVerbatim && isInRanges(start, directiveless);
    const condKind = isDirectiveless ? null : conditionalLineKind(lines[index]);
    if (condKind === 'endif') {
      events.push({ kind: 'region-close', pos: start });
      continue;
    }
    if (condKind === 'opener') {
      events.push({ kind: 'region-open', pos: start, line: lines[index] });
      continue;
    }
    const held = isDirectiveless ? null : singleLineConditional(lines[index]);
    const text = held?.text ?? lines[index];
    const textStart = start + (held?.start ?? 0);
    if (held !== null) {
      events.push(
        { kind: 'region-open', pos: start, line: held.opener, isLine: true },
        { kind: 'region-close', pos: textStart + text.length },
      );
    }
    if (lines[index].includes('include::')) includePlaces.set(textStart, places[index]);
    if (inVerbatim || places[index] === 'text') continue; // inside a verbatim/comment block or a paragraph — literal text
    const match = ATTR_ENTRY_LINE_RE.exec(text);
    if (match === null) continue;
    const unsetName = match[3] ?? match[4];
    if (unsetName !== undefined) {
      events.push({ kind: 'attribute', pos: textStart, name: unsetName.toLowerCase(), value: null });
      continue;
    }
    // A set entry: join `\`-continued lines into a single value. The ENTIRE entry span — the first
    // line's value AND any continuation lines — is value TEXT, so it is marked `consumed`: a
    // `{set:}`/`include::` appearing inside an attribute value is not a document-order directive and
    // must not be double-counted by the body scans below.
    let raw = match[2];
    while (VALUE_CONTINUATION_RE.test(raw) && index + 1 < lines.length) {
      raw = raw.replace(VALUE_CONTINUATION_RE, '').trimEnd() + ' ' + lines[index + 1].trim();
      index += 1;
      cursor += lines[index].length + 1;
    }
    consumed.push({ from: textStart, to: cursor });
    // The raw value (soft-set `@` marker still attached) is carried through; precedence is applied
    // in applyAttributeEvent (a `value@` is an overridable default; a plain entry is a normal set).
    events.push({ kind: 'attribute', pos: textStart, name: match[1].toLowerCase(), value: raw.trimEnd() });
  }

  const inConsumedValue = (pos: number): boolean => consumed.some((range) => pos >= range.from && pos < range.to);
  const skip = (pos: number): boolean => inConsumedValue(pos) || isInRanges(pos, verbatim);

  // Inline `{set:}` assignments anywhere in the body, excluding those inside a wrapped value
  // or a verbatim block.
  for (const match of content.matchAll(INLINE_SET_RE)) {
    if (skip(match.index ?? 0)) continue;
    const value = match[2] === undefined ? null : match[2];
    events.push({ kind: 'inline-set', pos: match.index ?? 0, name: match[1].toLowerCase(), value });
  }

  for (const { match, verbatim: isShown } of includeDirectives(content, verbatim, directiveless)) {
    const pos = match.index ?? 0;
    if (inConsumedValue(pos)) continue;
    events.push({ kind: 'include', pos, match, place: includePlaces.get(pos) ?? 'unknown', ...(isShown ? { verbatim: true } : {}) });
  }
  return events.toSorted((a, b) => a.pos - b.pos);
}

/**
 * Apply one attribute event to the running accumulator in document reading order, honoring
 * precedence:
 * - an unset removes the name;
 * - a soft-set (value ending in `@`) is an overridable default — it applies only when the name is
 *   not already in scope, so it cannot clobber an existing value (Asciidoctor soft-set precedence);
 * - a plain entry / inline-set overrides any existing value.
 *
 * Nested `{ref}`s in a set value are expanded against the attributes-so-far at definition time,
 * matching Asciidoctor.
 */
export function applyAttributeEvent(
  event: Extract<DocumentOrderEvent, { kind: 'attribute' | 'inline-set' }>,
  attributes: Map<string, string>,
): void {
  // `leveloffset` IS retained here (unlike other reserved-value handling): the running map doubles as
  // the conditional-gating scope, and real Asciidoctor treats `leveloffset` as an ordinary settable
  // attribute — so `ifdef::leveloffset[]` must see it. Its meaningless raw string is instead removed by
  // {@link stripReservedAttributes} at every boundary that returns VALUES to a consumer; the offset is
  // resolved through `effectiveLevelOffset` (reading the event value directly), never from this map.
  if (event.value === null) {
    attributes.delete(event.name);
    return;
  }
  const soft = event.value.endsWith(SOFT_SET_SUFFIX);
  if (soft && attributes.has(event.name)) return; // overridable default — do not clobber.
  const value = soft ? event.value.slice(0, -SOFT_SET_SUFFIX.length).trimEnd() : event.value;
  attributes.set(event.name, substitutePathAttributes(value, attributes));
}

/**
 * Apply a single line's attribute effects to a running accumulator, in document order, honoring
 * Asciidoctor precedence (set / prefix-or-suffix unset / inline `{set:}`, soft-set defaults). A
 * value continued with a trailing `\` is NOT joined here — the caller scanning line-by-line should
 * treat that as the start of a wrapped value; for include-target substitution the first physical
 * line already carries the leading value, which is sufficient. Used by the include assembler so a
 * later include target sees the same attribute state the resolution model computes.
 *
 * @param line - One physical line of content.
 * @param attributes - The accumulator, mutated in place.
 * @param isText - True when the line goes on with a paragraph, where only its inline assignments count.
 */
export function applyLineAttributes(line: string, attributes: Map<string, string>, isText = false): void {
  const entry = isText ? null : ATTR_ENTRY_LINE_RE.exec(line);
  if (entry !== null) {
    const unsetName = entry[3] ?? entry[4];
    if (unsetName === undefined) {
      applyAttributeEvent({ kind: 'attribute', pos: 0, name: entry[1].toLowerCase(), value: entry[2].trimEnd() }, attributes);
    } else {
      applyAttributeEvent({ kind: 'attribute', pos: 0, name: unsetName.toLowerCase(), value: null }, attributes);
    }
  }
  // Inline `{set:name:value}` / `{set:name!}` assignments anywhere on the line.
  for (const match of line.matchAll(INLINE_SET_RE)) {
    const value = match[2] === undefined ? null : match[2];
    applyAttributeEvent({ kind: 'inline-set', pos: 0, name: match[1].toLowerCase(), value }, attributes);
  }
}

/**
 * A step that folds a file's own events into `attributes` for a reader that counts every conditional
 * region, as it does not follow which of them the render shows. What a single-line conditional sets
 * counts only where the render is sure to read it: decided by what the render has set by then, not in a
 * region it skips, and not below an include, which may set what the condition names.
 *
 * @param attributes - The accumulator, mutated in place.
 * @param start - Attributes in effect at the top of the file that `attributes` leaves out, such as the
 *   renderer's own. They decide conditions alone. With null, no single-line conditional counts: a
 *   render that starts the file with `attributes` reads them itself.
 * @returns The step, to call with every event in document order.
 */
export function ownAttributeFold(attributes: Map<string, string>, start: ReadonlyMap<string, string> | null = new Map()): (event: WalkEvent) => void {
  // What the render has set so far, without the regions it skips.
  const rendered = new Map(attributes);
  const unsets = new Set<string>();
  const conditionScope = gatingScope(start ?? new Map(), rendered, unsets);
  const regions = new ConditionalRegionStack();
  let isInLine = false;
  let isBelowInclude = false;
  return (event) => {
    switch (event.kind) {
      case 'region-open': {
        regions.open(event.line, conditionScope);
        isInLine = event.isLine === true;
        break;
      }
      case 'region-close': {
        regions.close();
        isInLine = false;
        break;
      }
      case 'include': {
        if (event.verbatim !== true && regions.isActive()) isBelowInclude = true;
        break;
      }
      default: {
        if (isInLine && start === null) break;
        const isRead = regions.isActive() && !(isInLine && isBelowInclude);
        if (isRead) {
          applyAttributeEvent(event, rendered);
          if (rendered.has(event.name)) unsets.delete(event.name);
          else unsets.add(event.name);
        }
        if (isRead || !isInLine) applyAttributeEvent(event, attributes);
      }
    }
  };
}

/**
 * Apply a file's OWN attribute events (set/unset/inline-set, in document order) on top of a seeded
 * scope (its inherited context), honoring soft-set/unset precedence. Returns the resulting name →
 * value map. `start` decides conditions only, as {@link ownAttributeFold} tells.
 */
export function applyOwnAttributes(content: string, seed: ReadonlyMap<string, string>, start?: ReadonlyMap<string, string> | null): Map<string, string> {
  const attributes = new Map(seed);
  const apply = ownAttributeFold(attributes, start);
  for (const event of documentOrderEvents(content)) apply(event);
  return attributes;
}
