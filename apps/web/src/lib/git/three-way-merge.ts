/**
 * Pure three-way (diff3-style) merge of one conflicting text file, for the conflict resolver's
 * side-by-side panes. Works on LINE UNITS — each line together with its own terminator — so a hunk is
 * always a run of whole lines, the units concatenate back to the exact text, and a missing final
 * newline is an ordinary difference in the last unit (git's "\ No newline at end of file"), never a
 * special case.
 *
 * The line diff itself is `@codemirror/merge`'s `diff` (the same Myers implementation, with its
 * time/scan limits, the merge editor already ships) run over a string in which every distinct line
 * unit is encoded as one character. No React, no editor state: everything here is a function of its
 * arguments, so the merge rules are unit-tested directly.
 */
import { diff } from '@codemirror/merge';

/** A half-open `[from, to)` range of character offsets in one document. */
export interface TextRange {
  /** First offset in the range. */
  from: number;
  /** Offset just past the range; equal to `from` for an empty (insertion-point) range. */
  to: number;
}

/** A half-open `[from, to)` range of 0-based line indexes in one document. */
export interface LineRange {
  /** First line index in the range. */
  from: number;
  /** Line index just past the range; equal to `from` for an empty range. */
  to: number;
}

/** One changed region between two unit lists, in unit indexes (`A` = the first list). */
export interface UnitChange {
  /** First changed unit index in A. */
  fromA: number;
  /** Unit index just past the change in A (equal to `fromA` for an insertion). */
  toA: number;
  /** First changed unit index in B. */
  fromB: number;
  /** Unit index just past the change in B (equal to `fromB` for a deletion). */
  toB: number;
}

/**
 * Which side(s) changed a region relative to the merge base. `both` is the same change made on each
 * side (merged once, no conflict); only `conflict` needs the author's decision.
 */
export type MergeHunkKind = 'ours' | 'theirs' | 'both' | 'conflict';

/** One region where at least one side differs from the merge base. */
export interface MergeHunk {
  /** How the region merges — see {@link MergeHunkKind}. */
  kind: MergeHunkKind;
  /** The region in the merge base (empty when there is no base). */
  base: TextRange;
  /** The region in "ours". */
  ours: TextRange;
  /** The region in "theirs". */
  theirs: TextRange;
  /** The region in the computed result text. */
  result: TextRange;
  /** The merge base's text for the region. */
  baseText: string;
  /** Our text for the region. */
  oursText: string;
  /** Their text for the region. */
  theirsText: string;
}

/** A computed merge: the initial result text and every region that differs from the base. */
export interface ThreeWayMerge {
  /** Base with every non-conflicting change applied; a conflict's region still holds the base text. */
  result: string;
  /** Every changed region, in document order, with non-overlapping result ranges. */
  hunks: MergeHunk[];
}

/** How the author settles one hunk by taking text from the sides. */
export type HunkAction = 'ours' | 'theirs' | 'ours-then-theirs' | 'theirs-then-ours';

/**
 * Splits a text into line units, each keeping its own `\n`; only the last unit may lack one.
 *
 * @param text - The document text.
 * @returns The units, which concatenate back to exactly `text` (none for an empty text).
 */
export function splitLineUnits(text: string): string[] {
  return text.match(/[^\n]*\n|[^\n]+$/g) ?? [];
}

/** First UTF-16 surrogate code unit; the surrogate block is skipped so every code is one whole unit. */
const SURROGATE_START = 0xD8_00;
/** Size of the surrogate block. */
const SURROGATE_SIZE = 0x8_00;
/** How many distinct line units the one-character-per-unit encoding can represent. */
const MAX_ENCODABLE_UNITS = 0x1_00_00 - SURROGATE_SIZE;

/** Encodes unit number `index` as one UTF-16 code unit that is never half a surrogate pair. */
function encodeIndex(index: number): string {
  return String.fromCodePoint(index < SURROGATE_START ? index : index + SURROGATE_SIZE);
}

/**
 * Diffs two unit lists, treating each unit as an indivisible token.
 *
 * Above {@link MAX_ENCODABLE_UNITS} distinct units the encoding runs out, and the whole differing
 * middle (after trimming the common prefix/suffix) is reported as one change: coarser, but still a
 * correct description of A → B.
 *
 * @param a - The first document's units.
 * @param b - The second document's units.
 * @returns The changed regions, in order.
 */
export function diffLineUnits(a: readonly string[], b: readonly string[]): UnitChange[] {
  const codes = new Map<string, string>();
  const encode = (units: readonly string[]): string | null => {
    let encoded = '';
    for (const unit of units) {
      let code = codes.get(unit);
      if (code === undefined) {
        if (codes.size >= MAX_ENCODABLE_UNITS) return null;
        code = encodeIndex(codes.size);
        codes.set(unit, code);
      }
      encoded += code;
    }
    return encoded;
  };
  const encodedA = encode(a);
  const encodedB = encodedA === null ? null : encode(b);
  if (encodedA === null || encodedB === null) return coarseChange(a, b);
  return diff(encodedA, encodedB).map(({ fromA, toA, fromB, toB }) => ({ fromA, toA, fromB, toB }));
}

/** The single change covering everything between the common prefix and the common suffix. */
function coarseChange(a: readonly string[], b: readonly string[]): UnitChange[] {
  let prefix = 0;
  while (prefix < a.length && prefix < b.length && a[prefix] === b[prefix]) prefix++;
  let suffix = 0;
  while (
    suffix < a.length - prefix &&
    suffix < b.length - prefix &&
    a[a.length - 1 - suffix] === b[b.length - 1 - suffix]
  ) {
    suffix++;
  }
  if (prefix === a.length && prefix === b.length) return [];
  return [{ fromA: prefix, toA: a.length - suffix, fromB: prefix, toB: b.length - suffix }];
}

/** Character offset of every unit boundary: `offsets[i]` is where unit `i` starts. */
function unitOffsets(units: readonly string[]): number[] {
  const offsets = [0];
  for (const unit of units) offsets.push((offsets.at(-1) ?? 0) + unit.length);
  return offsets;
}

/** A side's change list, with the running index into it, for the cluster sweep. */
interface SideCursor {
  changes: readonly UnitChange[];
  /** Unit offset (side minus base) accumulated from this side's changes before the cluster. */
  delta: number;
}

/** The side-document unit range covering base units `[baseFrom, baseTo)`, given the cluster's changes. */
function sideRange(cursor: SideCursor, members: readonly UnitChange[], baseFrom: number, baseTo: number): LineRange {
  if (members.length === 0) return { from: baseFrom + cursor.delta, to: baseTo + cursor.delta };
  const first = members[0];
  const last = members.at(-1) ?? first;
  return { from: first.fromB - (first.fromA - baseFrom), to: last.toB + (baseTo - last.toA) };
}

/** Advances a side cursor past the cluster's member changes. */
function advance(cursor: SideCursor, members: readonly UnitChange[]): void {
  for (const change of members) cursor.delta += change.toB - change.fromB - (change.toA - change.fromA);
}

/**
 * Three-way merges one file. Changes from each side are diffed against the base; regions where only
 * one side changed (or both made the same change) are applied, and regions both sides changed
 * differently become conflicts that keep the base text. As in git, changes that touch (adjacent
 * lines) count as overlapping. With no merge base (both sides added the file), nothing can be
 * attributed to one side, so every difference between the two is a conflict.
 *
 * @param base - The merge base text, or null when the file has none.
 * @param ours - Our text.
 * @param theirs - Their text.
 * @returns The initial result text and every changed region.
 */
export function computeThreeWayMerge(base: string | null, ours: string, theirs: string): ThreeWayMerge {
  const oursUnits = splitLineUnits(ours);
  const theirsUnits = splitLineUnits(theirs);
  const oursOffsets = unitOffsets(oursUnits);
  const theirsOffsets = unitOffsets(theirsUnits);
  if (base === null) return mergeWithoutBase(ours, theirs, oursUnits, theirsUnits, oursOffsets, theirsOffsets);

  const baseUnits = splitLineUnits(base);
  const baseOffsets = unitOffsets(baseUnits);
  const oursCursor: SideCursor = { changes: diffLineUnits(baseUnits, oursUnits), delta: 0 };
  const theirsCursor: SideCursor = { changes: diffLineUnits(baseUnits, theirsUnits), delta: 0 };

  const hunks: MergeHunk[] = [];
  let result = '';
  let baseIndex = 0;
  let oursIndex = 0;
  let theirsIndex = 0;

  while (oursIndex < oursCursor.changes.length || theirsIndex < theirsCursor.changes.length) {
    // Seed the cluster with whichever side's next change starts first in the base, then keep
    // absorbing changes from either side that overlap or touch the cluster's base range.
    const nextOurs = oursCursor.changes[oursIndex];
    const nextTheirs = theirsCursor.changes[theirsIndex];
    const seed = nextTheirs === undefined || (nextOurs !== undefined && nextOurs.fromA <= nextTheirs.fromA) ? nextOurs : nextTheirs;
    let clusterFrom = seed.fromA;
    let clusterTo = seed.toA;
    const oursMembers: UnitChange[] = [];
    const theirsMembers: UnitChange[] = [];
    let grew = true;
    while (grew) {
      grew = false;
      const candidateOurs = oursCursor.changes[oursIndex];
      if (candidateOurs !== undefined && candidateOurs.fromA <= clusterTo) {
        oursMembers.push(candidateOurs);
        clusterFrom = Math.min(clusterFrom, candidateOurs.fromA);
        clusterTo = Math.max(clusterTo, candidateOurs.toA);
        oursIndex++;
        grew = true;
      }
      const candidateTheirs = theirsCursor.changes[theirsIndex];
      if (candidateTheirs !== undefined && candidateTheirs.fromA <= clusterTo) {
        theirsMembers.push(candidateTheirs);
        clusterFrom = Math.min(clusterFrom, candidateTheirs.fromA);
        clusterTo = Math.max(clusterTo, candidateTheirs.toA);
        theirsIndex++;
        grew = true;
      }
    }

    result += baseUnits.slice(baseIndex, clusterFrom).join('');
    const oursRange = sideRange(oursCursor, oursMembers, clusterFrom, clusterTo);
    const theirsRange = sideRange(theirsCursor, theirsMembers, clusterFrom, clusterTo);
    advance(oursCursor, oursMembers);
    advance(theirsCursor, theirsMembers);

    const baseText = baseUnits.slice(clusterFrom, clusterTo).join('');
    const oursText = oursUnits.slice(oursRange.from, oursRange.to).join('');
    const theirsText = theirsUnits.slice(theirsRange.from, theirsRange.to).join('');
    let kind: MergeHunkKind = 'conflict';
    if (theirsMembers.length === 0) kind = 'ours';
    else if (oursMembers.length === 0) kind = 'theirs';
    else if (oursText === theirsText) kind = 'both';

    const hunk: MergeHunk = {
      kind,
      base: { from: baseOffsets[clusterFrom], to: baseOffsets[clusterTo] },
      ours: { from: oursOffsets[oursRange.from], to: oursOffsets[oursRange.to] },
      theirs: { from: theirsOffsets[theirsRange.from], to: theirsOffsets[theirsRange.to] },
      result: { from: result.length, to: result.length },
      baseText,
      oursText,
      theirsText,
    };
    result += initialResultText(hunk);
    hunk.result.to = result.length;
    hunks.push(hunk);
    baseIndex = clusterTo;
  }
  result += baseUnits.slice(baseIndex).join('');
  return { result, hunks };
}

/** The add/add case: the common lines stay, every difference is a conflict whose result starts empty. */
function mergeWithoutBase(
  ours: string,
  theirs: string,
  oursUnits: readonly string[],
  theirsUnits: readonly string[],
  oursOffsets: readonly number[],
  theirsOffsets: readonly number[],
): ThreeWayMerge {
  const hunks: MergeHunk[] = [];
  let result = '';
  let oursIndex = 0;
  for (const change of diffLineUnits(oursUnits, theirsUnits)) {
    result += oursUnits.slice(oursIndex, change.fromA).join('');
    hunks.push({
      kind: 'conflict',
      base: { from: 0, to: 0 },
      ours: { from: oursOffsets[change.fromA], to: oursOffsets[change.toA] },
      theirs: { from: theirsOffsets[change.fromB], to: theirsOffsets[change.toB] },
      result: { from: result.length, to: result.length },
      baseText: '',
      oursText: ours.slice(oursOffsets[change.fromA], oursOffsets[change.toA]),
      theirsText: theirs.slice(theirsOffsets[change.fromB], theirsOffsets[change.toB]),
    });
    oursIndex = change.toA;
  }
  result += oursUnits.slice(oursIndex).join('');
  return { result, hunks };
}

/**
 * The text a hunk contributes to the freshly computed result: the changed side's text, or the base
 * for a conflict (which the author has not decided yet).
 *
 * @param hunk - The region's kind and its base/ours/theirs texts.
 * @returns The region's initial result text.
 */
export function initialResultText(hunk: Pick<MergeHunk, 'kind' | 'baseText' | 'oursText' | 'theirsText'>): string {
  switch (hunk.kind) {
    case 'ours':
    case 'both': {
      return hunk.oursText;
    }
    case 'theirs': {
      return hunk.theirsText;
    }
    case 'conflict': {
      return hunk.baseText;
    }
  }
}

/** Concatenates two regions, inserting a line break when the first one ends mid-line. */
function joinRegions(first: string, second: string): string {
  if (first.length === 0 || second.length === 0 || first.endsWith('\n')) return first + second;
  return `${first}\n${second}`;
}

/**
 * The text a hunk's result region becomes for a given action.
 *
 * @param hunk - The hunk's two side texts.
 * @param action - Which side(s) to take, and in what order.
 * @returns The replacement text for the hunk's result region.
 */
export function hunkReplacement(hunk: Pick<MergeHunk, 'oursText' | 'theirsText'>, action: HunkAction): string {
  switch (action) {
    case 'ours': {
      return hunk.oursText;
    }
    case 'theirs': {
      return hunk.theirsText;
    }
    case 'ours-then-theirs': {
      return joinRegions(hunk.oursText, hunk.theirsText);
    }
    case 'theirs-then-ours': {
      return joinRegions(hunk.theirsText, hunk.oursText);
    }
  }
}

/** The slice of CodeMirror's `Text` API {@link rangeToLineSpan} needs: 1-based line lookup by offset. */
export interface LineLookup {
  /**
   * Finds the line containing an offset.
   *
   * @param position - A character offset.
   * @returns The 1-based number and start offset of the line containing it.
   */
  lineAt(position: number): { number: number; from: number };
}

/**
 * Converts a character range to the 0-based lines it covers. A range ending inside a line (the
 * last line has no final newline, or an edit left it there) counts that line as covered.
 *
 * @param document - Line lookup over the document the range belongs to.
 * @param range - The character range.
 * @returns The covered half-open line span; empty for an empty range.
 */
export function rangeToLineSpan(document: LineLookup, range: TextRange): LineRange {
  const fromLine = document.lineAt(range.from).number - 1;
  if (range.to <= range.from) return { from: fromLine, to: fromLine };
  const end = document.lineAt(range.to);
  return { from: fromLine, to: end.number - 1 + (end.from === range.to ? 0 : 1) };
}

/** A pair of corresponding line spans in two documents (a changed region seen from each). */
export interface AlignedSegment {
  /** The region in the source document. */
  a: LineRange;
  /** The same region in the target document. */
  b: LineRange;
}

/**
 * Maps a (possibly fractional) line position in one document to the corresponding position in
 * another, for synchronized scrolling. Outside changed regions the two documents line up one to one
 * (shifted by the size differences before); inside one the position is interpolated.
 *
 * @param segments - The changed regions, in order, non-overlapping on both sides.
 * @param line - A 0-based line position in the source document.
 * @returns The corresponding 0-based line position in the target document.
 */
export function mapLine(segments: readonly AlignedSegment[], line: number): number {
  let offset = 0;
  for (const { a, b } of segments) {
    if (line < a.from) return line + offset;
    if (line < a.to) return b.from + ((line - a.from) * (b.to - b.from)) / (a.to - a.from);
    offset = b.to - a.to;
  }
  return line + offset;
}

/** The part of a hunk's live state conflict navigation reads. */
export interface HunkNavigationState {
  /** The hunk's merge kind. */
  kind: MergeHunkKind;
  /** Whether the author has settled it. */
  resolved: boolean;
}

/**
 * Finds the next (or previous) unresolved conflict, wrapping around the document.
 *
 * @param states - Every hunk's kind and resolved flag, in document order.
 * @param current - The index navigation starts from, or null to start at an end.
 * @param direction - `1` for next, `-1` for previous.
 * @returns The index of the unresolved conflict found, or null when none is left.
 */
export function nextConflictIndex(
  states: readonly HunkNavigationState[],
  current: number | null,
  direction: 1 | -1,
): number | null {
  const count = states.length;
  if (count === 0) return null;
  const start = current ?? (direction === 1 ? count - 1 : 0);
  for (let step = 1; step <= count; step++) {
    const index = (((start + direction * step) % count) + count) % count;
    const state = states[index];
    if (state.kind === 'conflict' && !state.resolved) return index;
  }
  return null;
}

/**
 * How a hunk's region in the result pane is shown: still `unresolved` (a conflict awaiting a
 * decision), `resolved` (a conflict the author settled), or `merged` (a one-sided or identical change
 * applied automatically).
 */
export type ResultHunkStatus = 'unresolved' | 'resolved' | 'merged';

/**
 * @param hunk - The hunk's kind and resolved flag.
 * @returns How its result region is shown.
 */
export function resultHunkStatus(hunk: HunkNavigationState): ResultHunkStatus {
  if (!hunk.resolved) return 'unresolved';
  return hunk.kind === 'conflict' ? 'resolved' : 'merged';
}

/**
 * How a hunk's region in a side pane is shown: part of an undecided `conflict`, or — once decided —
 * whether that side's text is the `same` as the result's region or `differs` from it (the side diffed
 * against the result).
 */
export type SideHunkStatus = 'conflict' | 'differs' | 'same';

/**
 * @param hunk - The hunk's kind and resolved flag.
 * @param sideText - The side's text for the region.
 * @param resultText - The result pane's current text for the region.
 * @returns How the side's region is shown.
 */
export function sideHunkStatus(hunk: HunkNavigationState, sideText: string, resultText: string): SideHunkStatus {
  if (hunk.kind === 'conflict' && !hunk.resolved) return 'conflict';
  return sideText === resultText ? 'same' : 'differs';
}
