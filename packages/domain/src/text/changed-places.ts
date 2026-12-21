import type { TextRange } from '@asciidocollab/asciidoc-core';
import type { RevisionAuthor } from '../ports/storage/collaborative-document-service';
import { rangeAfter, type TextEdit } from './carry-over';
import { TextPlaces } from './text-anchor';

/** Most places told apart; whoever is that far behind reads the document again. */
export const CHANGED_PLACES_MAX = 1000;

/** One revision, as far as its places go. */
export interface PlacedRevision {
  /** Who made it. */
  readonly author: RevisionAuthor;
  /** When. */
  readonly at: Date;
  /** Its edits, in the coordinates of the text before it, ordered and not overlapping. */
  readonly edits: readonly TextEdit[];
}

/** A stretch of the latest text that somebody changed. */
export interface ChangedPlace {
  /** Who changed it. */
  readonly author: RevisionAuthor;
  /** When, for the last time. */
  readonly at: Date;
  /** Where it is; empty where text was only removed. */
  readonly range: TextRange;
}

function sameAuthor(a: RevisionAuthor, b: RevisionAuthor): boolean {
  if (a.grantId === null || b.grantId === null) return a.grantId === b.grantId && a.userId.equals(b.userId);
  return a.grantId.equals(b.grantId);
}

/** Adds a place, joined with those of the same author it touches. */
function add(places: readonly ChangedPlace[], added: ChangedPlace): ChangedPlace[] {
  let { from, to } = added.range;
  const apart = places.filter(({ author, range }) => {
    if (!sameAuthor(author, added.author) || range.from > to || range.to < from) return true;
    from = Math.min(from, range.from);
    to = Math.max(to, range.to);
    return false;
  });
  return [...apart, { ...added, range: { from, to } }];
}

/** The places the edits of a revision fill in the text after it. */
function placesOf({ author, at, edits }: PlacedRevision): ChangedPlace[] {
  let shift = 0;
  return edits.map(({ from, to, insert }) => {
    const start = from + shift;
    shift += insert.length - (to - from);
    return { author, at, range: { from: start, to: start + insert.length } };
  });
}

/**
 * Finds where, in the latest text, people and agents changed a document. What one author wrote in one
 * place over several revisions is one place; nothing says what was there before.
 *
 * @param revisions - The revisions, the oldest first.
 * @param reported - Whose changes are asked about; the others only move the places.
 * @returns The places from the start of the text to its end, or null when there are too many to list.
 */
export function changedPlaces(revisions: readonly PlacedRevision[], reported: (author: RevisionAuthor) => boolean): ChangedPlace[] | null {
  let places: ChangedPlace[] = [];
  for (const revision of revisions) {
    places = places.map((place) => ({ ...place, range: rangeAfter(place.range, revision.edits) }));
    if (!reported(revision.author)) continue;
    if (places.length + revision.edits.length > 2 * CHANGED_PLACES_MAX) return null;
    for (const place of placesOf(revision)) places = add(places, place);
    if (places.length > CHANGED_PLACES_MAX) return null;
  }
  return places.toSorted((a, b) => a.range.from - b.range.from || a.range.to - b.range.to);
}

/**
 * Names the lines some places are in. A place that ends with a line break ends in the line it closes.
 *
 * @param text - The text the places are in.
 * @param ranges - The places.
 * @returns The first and last line of each, from 1.
 */
export function linesChanged(text: string, ranges: readonly TextRange[]): TextRange[] {
  const places = new TextPlaces(text, () => []);
  return ranges.map(({ from, to }) => {
    const last = to > from && text[to - 1] === '\n' ? to - 1 : to;
    return { from: places.lineAt(from), to: places.lineAt(last) };
  });
}

/**
 * Names the lines some claimed regions are in. A region ends before the line break of its last line, so one
 * that now ends with a break has lost the text of that line and still holds the empty line.
 *
 * @param text - The text the regions are in.
 * @param ranges - The regions.
 * @returns The first and last line of each, from 1.
 */
export function linesClaimed(text: string, ranges: readonly TextRange[]): TextRange[] {
  const places = new TextPlaces(text, () => []);
  return ranges.map(({ from, to }) => ({ from: places.lineAt(from), to: places.lineAt(to) }));
}
