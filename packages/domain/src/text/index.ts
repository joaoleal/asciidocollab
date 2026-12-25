/** @file Pure text algebra shared by collaboration and the API: carrying changes and anchors over later edits. */
export {
  carryOver,
  carryRange,
  moveEdits,
  changedMiddle,
  expectedTextAtAnchor,
  expectedTextHolds,
  findEdits,
  findLineEdits,
  holdsChange,
  rangeAfter,
  removedCharacters,
  type AnchorCheck,
  type AnchoredExpectation,
  type TextEdit,
} from './carry-over';
export { changedPlaces, CHANGED_PLACES_MAX, linesChanged, linesClaimed, type ChangedPlace, type PlacedRevision } from './changed-places';
export { composeEdits } from './compose-edits';
export { composeJournaledEdits, textBefore, type JournaledEdit } from './journaled-edit';
export { changedRegions, TextPlaces, type SectionLines } from './text-anchor';
export { textVersion } from './text-version';
