/** @file Pure text algebra shared by collaboration and the API: carrying changes and anchors over later edits. */
export {
  carryOver,
  carryRange,
  expectedTextAtAnchor,
  expectedTextHolds,
  findEdits,
  holdsChange,
  type AnchorCheck,
  type AnchoredExpectation,
  type TextEdit,
} from './carry-over';
export { composeEdits } from './compose-edits';
