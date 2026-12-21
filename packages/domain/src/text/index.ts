/** @file Pure text algebra shared by collaboration and the API: carrying changes and anchors over later edits. */
export {
  carryOver,
  carryRange,
  expectedTextAtAnchor,
  expectedTextHolds,
  findEdits,
  findLineEdits,
  holdsChange,
  type AnchorCheck,
  type AnchoredExpectation,
  type TextEdit,
} from './carry-over';
export { composeEdits } from './compose-edits';
export { composeJournaledEdits, textBefore, type JournaledEdit } from './journaled-edit';
export { changedRegions, TextPlaces, type SectionLines } from './text-anchor';
