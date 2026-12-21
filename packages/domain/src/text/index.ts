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
export { changedRegions, rangeOfLines, resolveTextAnchor, type SectionLines } from './text-anchor';
