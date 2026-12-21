import type { TextRange } from '@asciidocollab/asciidoc-core';
import type { RevisionAuthor } from '../ports/storage/collaborative-document-service';
import { moverOver, type TextEdit } from './carry-over';
import { TextPlaces } from './text-anchor';

/** Most places told apart; whoever is that far behind reads the document again. */
export const CHANGED_PLACES_MAX = 1000;

/** Most steps taken to find the places: each revision takes one per place so far and one per edit of its own. */
export const CHANGED_PLACES_WORK_MAX = 200_000;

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

/** Tells authors apart: an agent from the person it acts for, and two agents of one person. */
function keyOf({ grantId, userId }: RevisionAuthor): string {
  return grantId === null ? `user ${userId.value}` : `grant ${grantId.value}`;
}

function inTextOrder(places: readonly ChangedPlace[]): ChangedPlace[] {
  return places.toSorted((a, b) => a.range.from - b.range.from || a.range.to - b.range.to);
}

/** Joins the places of the same author that touch. */
function joined(places: readonly ChangedPlace[]): ChangedPlace[] {
  const apart: ChangedPlace[] = [];
  const lastOf = new Map<string, number>();
  for (const place of inTextOrder(places)) {
    const key = keyOf(place.author);
    const index = lastOf.get(key);
    const last = index === undefined ? undefined : apart[index];
    if (index === undefined || last === undefined || last.range.to < place.range.from) {
      lastOf.set(key, apart.length);
      apart.push(place);
    } else {
      const range = { from: last.range.from, to: Math.max(last.range.to, place.range.to) };
      apart[index] = { author: place.author, at: new Date(Math.max(last.at.getTime(), place.at.getTime())), range };
    }
  }
  return apart;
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
 * @returns The places from the start of the text to its end, or null when there are too many to list or finding them
 *   takes too long.
 */
export function changedPlaces(revisions: readonly PlacedRevision[], reported: (author: RevisionAuthor) => boolean): ChangedPlace[] | null {
  let places: ChangedPlace[] = [];
  let work = 0;
  for (const revision of revisions) {
    work += places.length + revision.edits.length;
    if (work > CHANGED_PLACES_WORK_MAX) return null;
    const move = moverOver(revision.edits);
    places = places.map(({ author, at, range }) => ({ author, at, range: move(range) }));
    if (!reported(revision.author)) continue;
    if (places.length + revision.edits.length > 2 * CHANGED_PLACES_MAX) return null;
    places = joined([...places, ...placesOf(revision)]);
    if (places.length > CHANGED_PLACES_MAX) return null;
  }
  return inTextOrder(places);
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
