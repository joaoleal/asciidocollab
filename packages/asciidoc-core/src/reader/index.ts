/**
 * Reads the structure of an AsciiDoc document as Asciidoctor does: what each line is, and the titles, ids, entries and
 * includes in it. Nothing else in the package or the applications uses it yet.
 */
export { readEveryRegion, readStructure, unsureLines, type Reading, type ReadOptions, type RegionReadings } from './read-structure';
export { placeIn } from './structure';
export type { ConditionAnswers } from './conditions';
export type { SourceLine } from './source-line';
export type { IncludeAnswer, IncludeResolver } from './preprocessor';
export type {
  AnchorEvent, DocumentStructure, EntryEvent, HeadingEvent, IncludeEvent, LineKind, MarkupText, Place, SkippedRegion, StructureEvent, TextLine, UnclosedEvent,
} from './structure';
export type { FenceContext } from './line-grammar';
export { readsCrossReferences, type Substitution } from './substitutions';
