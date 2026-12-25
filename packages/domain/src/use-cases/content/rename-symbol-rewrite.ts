import { extractReferences, definitionSymbols } from '@asciidocollab/asciidoc-core';
import { ProjectSymbol } from '../../types/asciidoc';
import { rangeOfName } from './name-range';
import { PlacedEdit } from './same-text-places';
import { RenamableSymbolKind } from './rename-symbol-validation';

/**
 * Pure text-rewriting core for symbol renames: name matching,
 * conflict detection, and computing the definition + reference edits for
 * one file's content. No repositories, no I/O — extracted from the use case so the
 * scan logic lives in one place and is testable in isolation.
 */

/** A name comparison predicate for a given symbol/reference candidate name. */
export type NameMatcher = (candidate: string) => boolean;

/** The id part of an xref target, dropping any `file.adoc#` prefix and `,label` suffix. */
function xrefAnchorId(target: string): string {
  const hashIndex = target.indexOf('#');
  return hashIndex === -1 ? target : target.slice(hashIndex + 1);
}

/** Replace the id part of an xref target with `newName`, preserving any `file.adoc#` path prefix. */
function rewriteXrefTarget(target: string, newName: string): string {
  const hashIndex = target.indexOf('#');
  return hashIndex === -1 ? newName : target.slice(0, hashIndex + 1) + newName;
}

/**
 * Builds a name-comparison predicate for a kind. Anchors are case-sensitive,
 * attributes are not (Asciidoctor downcases attribute names).
 *
 * @param kind - The symbol kind being renamed.
 * @param name - The name to compare candidates against.
 * @returns A predicate that returns true when a candidate matches `name`.
 */
export function nameMatcher(kind: RenamableSymbolKind, name: string): NameMatcher {
  if (kind === 'attribute') {
    const lower = name.toLowerCase();
    return (candidate) => candidate.toLowerCase() === lower;
  }
  return (candidate) => candidate === name;
}

/**
 * Reports whether the file's symbols include a definition of the new name that is
 * a distinct symbol from the one being renamed, so that renaming would silently
 * merge two symbols (warn before breaking).
 *
 * @param symbols - The symbols defined in the file.
 * @param symbolKind - The kind of symbol being renamed.
 * @param matchesNew - Predicate matching the proposed new name.
 * @param matchesOld - Predicate matching the current (old) name.
 * @returns True when a conflicting definition of the new name exists.
 */
export function hasConflictingDefinition(
  symbols: ProjectSymbol[],
  symbolKind: RenamableSymbolKind,
  matchesNew: NameMatcher,
  matchesOld: NameMatcher,
): boolean {
  // An anchor rename also collides with a heading's auto-generated section id (it shares the xref
  // namespace), so consider the whole definition set for the family — not just same-kind symbols —
  // via the single `definitionSymbols` authority (which drops a section an explicit anchor declares).
  return definitionSymbols(symbols, symbolKind).some(
    (symbol) => matchesNew(symbol.name) && !matchesOld(symbol.name),
  );
}

/** The start of the line a definition stands on, when that is a conditional (`ifndef::name[`), else `''`. */
function conditionBefore(content: string, definition: ProjectSymbol): string {
  const before = content.slice(content.lastIndexOf('\n', definition.range.from) + 1, definition.range.from);
  return /^ifn?def::[^[\]\s]+\[$/.test(before) ? before : '';
}

/**
 * Reports whether a definition only gives the name a default (`ifndef::name[:name: x]`). It belongs to
 * the attribute defined elsewhere rather than being another one of the same name.
 *
 * @param content - The file's full text.
 * @param symbol - The definition, as found in `content`.
 * @param matches - Predicate matching the attribute's name.
 * @returns True when the definition stands in a conditional on one line that skips it once the name is set.
 */
export function isDefaultDefinition(content: string, symbol: ProjectSymbol, matches: NameMatcher): boolean {
  // In a `+` list, one name being set does not skip the line, so it can still replace a value.
  const names = /^ifndef::(.+)\[$/.exec(conditionBefore(content, symbol))?.[1] ?? '';
  return names.split(',').some((name) => matches(name));
}

/**
 * Builds the definition + reference edits needed to rename `oldName` to `newName`
 * within one file's content.
 *
 * @param symbolKind - The kind of symbol being renamed.
 * @param oldName - The current symbol name.
 * @param newName - The replacement name.
 * @param content - The file's full text.
 * @param symbols - The symbols defined in the file (from {@link extractSymbols}).
 * @param matchesOld - Predicate matching the current (old) name.
 * @returns The edits, each of just the name (a default's with its condition), in no order.
 */
export function computeEdits(
  symbolKind: RenamableSymbolKind,
  oldName: string,
  newName: string,
  content: string,
  symbols: ProjectSymbol[],
  matchesOld: NameMatcher,
): PlacedEdit[] {
  const edits: PlacedEdit[] = [];

  // Definitions (the `[[old]]` / `:old:` declaration itself).
  for (const symbol of symbols) {
    if (symbol.kind !== symbolKind || !matchesOld(symbol.name)) continue;
    // With the condition on its line, or `ifndef::old[:old: x]` would no longer give way to a value.
    const condition = symbolKind === 'attribute' ? conditionBefore(content, symbol) : '';
    const name = rangeOfName(content, symbol.range, symbol.name);
    if (name === null) continue;
    const place = { from: symbol.range.from - condition.length, to: symbol.range.to };
    const from = condition === '' ? name.from : place.from;
    const insert =
      condition.replaceAll(/(?<=[:,+])[^:,+[]+/g, (candidate) => (matchesOld(candidate) ? newName : candidate)) +
      (condition === '' ? '' : content.slice(symbol.range.from, name.from)) +
      newName;
    if (insert !== content.slice(from, name.to)) edits.push({ from, to: name.to, insert, place });
  }

  // A `<<old>>` reference in a file that locally defines `old` as a SECTION heading resolves to THAT
  // local section, not the identically-derived section being renamed elsewhere. Since a rename never
  // rewrites a section heading, rewriting such a reference would leave it dangling (pointing at an id
  // no heading in this file carries). So a file that owns the id through its own section keeps its
  // references — unless an explicit `[[old]]`/`[#old]` anchor also declares it, in which case that
  // anchor is the symbol being renamed and its references do follow.
  const ownsIdViaLocalSection =
    symbolKind === 'anchor' &&
    symbols.some((symbol) => symbol.kind === 'section' && matchesOld(symbol.name)) &&
    !symbols.some((symbol) => symbol.kind === 'anchor' && matchesOld(symbol.name));

  // References (the `<<old>>` / `{old}` usages).
  const references = ownsIdViaLocalSection ? [] : extractReferences('', content);
  // A name in an include's path has its place in the directive: its own text is no sign of a reference elsewhere.
  const includes = references.filter(({ kind }) => kind === 'include').map(({ range }) => range);
  for (const reference of references) {
    let insert: string;
    if (symbolKind === 'anchor' && reference.kind === 'xref' && xrefAnchorId(reference.target) === oldName) {
      insert = rewriteXrefTarget(reference.target, newName);
    } else if (symbolKind === 'attribute' && reference.kind === 'attributeRef' && matchesOld(reference.target)) {
      insert = newName;
    } else {
      continue;
    }
    const target = rangeOfName(content, reference.range, reference.target);
    if (target === null || insert === reference.target) continue;
    const include = includes.find(({ from, to }) => target.from >= from && target.to <= to);
    edits.push({ ...target, insert, place: include ?? reference.range });
  }

  return edits;
}

// Re-export so the use case's first-pass scan reads naturally alongside the rewrite helpers.
export { extractSymbols } from '@asciidocollab/asciidoc-core';
