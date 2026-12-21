import type { Diagnostic } from '@codemirror/lint';
import { spanToDocumentRange, type PlaceholderSpan, type ProseSegment } from '../prose-segments';
import { categoryForLintKind, GRAMMAR_CATEGORY_MARK_CLASS, type GrammarCategory } from './category-colors';
import { grammarSuggestionActions } from './apply-suggestion';
import { lintRuleLabel } from './lint-rule-label';
import type { EngineLint, EngineSuggestion } from './harper-engine';

/**
 * Maps one Harper lint (found in a prose segment) to a CodeMirror {@link Diagnostic}, translating the
 * segment-local span to an absolute document range and tagging it with a UI category so the theme
 * colours the underline, gutter, tooltip, and panel consistently.
 *
 * Pure: it takes the lint plus the segment that produced it and returns plain data, so it unit-tests
 * without an engine or editor. The apply/ignore/add-to-dictionary actions are attached by the lint
 * source that owns the worker client, not here.
 */

/** A CodeMirror diagnostic enriched with the writing-issue category and its suggested fixes. */
export interface GrammarDiagnostic extends Diagnostic {
  /** The writing-issue category driving this diagnostic's colour. */
  category: GrammarCategory;
  /**
   * The suggested fixes for this issue. Each targets the diagnostic's `[from, to]` span (or inserts
   * after it), so the popover and apply flow need only the diagnostic plus the chosen suggestion.
   */
  grammarSuggestions: EngineSuggestion[];
  /**
   * The engine's own lint object, carried by IDENTITY. Ignoring a lint is the one operation that
   * cannot be expressed in coordinates: the engine matches the lint against the exact object it
   * handed out, so a structurally identical copy is rejected.
   */
  grammarLint: EngineLint;
  /**
   * The prose segment's text, which is the coordinate system the lint's own span is in. `ignore`
   * re-lints this text to locate the lint, so it must be the segment, not the whole document.
   */
  grammarSegmentText: string;
}

/**
 * The label shown under a diagnostic when the lint names no rule.
 *
 * CodeMirror renders `Diagnostic.source` beneath the message in its lint tooltip, so this string is
 * READER-FACING, not an internal tag. Naming the engine there told the reader nothing they could act
 * on — every issue in the panel comes from the same engine — so the rule's own name goes there instead
 * (see {@link lintToDiagnostic}) and this remains only as the honest fallback for a lint that names no
 * rule: "it came from Harper, but not which check" beats an empty line or an invented name.
 */
export const GRAMMAR_DIAGNOSTIC_SOURCE = 'harper';

/**
 * Convert a Harper lint into a category-tagged CodeMirror diagnostic.
 *
 * @param lint - The lint found by the engine, with its span in the segment's own coordinates.
 * @param segment - The prose segment the lint was found in, providing the offset map back to the document.
 * @returns The diagnostic to render, positioned in absolute document coordinates.
 */
export function lintToDiagnostic(lint: EngineLint, segment: ProseSegment): GrammarDiagnostic {
  const { from, to } = spanToDocumentRange(segment, lint.span.start, lint.span.end);
  const category = categoryForLintKind(lint.kind);
  // A fix that replaces or removes the span would overwrite the construct a placeholder stands for, and
  // one that inserts after a display formula would write onto its closing fence.
  // The same goes for any span over markup the checker never saw (a dropped `*`): the range a fix
  // rewrites would take the markup with it.
  // An insertion lands after the span's last character, which is inside the construct unless the span
  // ends with the whole noun.
  const touched = touchedPlaceholders(lint.span, segment);
  const insertOnly = touched.length > 0 || coversHiddenText(lint.span, segment);
  const suggestions = touched.some((placeholder) => placeholder.block === true || placeholder.end > lint.span.end)
    ? []
    : (insertOnly ? lint.suggestions.filter((suggestion) => suggestion.kind === 'insert-after') : lint.suggestions);
  return {
    from,
    to,
    severity: 'info',
    // The rule that fired, which CodeMirror shows under the message in its tooltip — the same specific
    // name the Writing Issues panel puts on each card (`SentenceCapitalization`, not `Spelling`), so the
    // two surfaces name the same thing and a reader can find it in the Rules list.
    source: lintRuleLabel(lint.rule) ?? GRAMMAR_DIAGNOSTIC_SOURCE,
    message: lint.message,
    markClass: GRAMMAR_CATEGORY_MARK_CLASS[category],
    category,
    grammarSuggestions: suggestions,
    grammarLint: lint,
    grammarSegmentText: segment.text,
    // One-click fixes in the inline lint tooltip (the "diagnostic/tooltip surface"). Each applies its
    // fix as an ordinary document change through the CRDT.
    actions: grammarSuggestionActions(suggestions),
  };
}

/** The engine's rule that wants a dash character for hyphens. */
const DASHES_RULE = 'Dashes';

/** The engine's rule that wants the ellipsis character for three dots. */
const ELLIPSIS_RULE = 'UseEllipsisCharacter';

/** The engine's rule that wants every sentence to start with a capital letter. */
const SENTENCE_CAPITALIZATION_RULE = 'SentenceCapitalization';

/**
 * Whether a lint should be reported for the segment it was found in.
 *
 * A list item, a table cell or a description is a fragment that may properly begin in lowercase
 * (`* administering Linux servers;`), so the capitalisation lint on its OPENING word is the checker
 * misreading the fragment as a sentence; a capitalisation lint later in the fragment still stands. A
 * lint whose span holds nothing but placeholder nouns (`Code Code` for two adjacent code spans) is about
 * the stand-ins, not the author's words, unless its fix only inserts text after them. A lint asking
 * for a dash or an ellipsis character where Asciidoctor already renders one (`--`, `...`) is moot.
 *
 * @param lint - The lint the engine reported.
 * @param segment - The segment it was found in.
 * @returns `false` for a fragment's opening-capitalisation lint and for a lint about placeholders alone.
 */
export function isReportableLint(lint: Pick<EngineLint, 'rule' | 'span' | 'suggestions'>, segment: ProseSegment): boolean {
  if (segment.fragment === true && lint.rule === SENTENCE_CAPITALIZATION_RULE && lint.span.start === 0) return false;
  if (rendersAsReplacement(lint, segment.text)) return false;
  if (!onlyPlaceholders(lint.span, segment)) return true;
  // About placeholders alone: only a fix inserting after an inline construct is still the author's to take.
  const insertsOnly = lint.suggestions.length > 0 && lint.suggestions.every((suggestion) => suggestion.kind === 'insert-after');
  return insertsOnly && !touchedPlaceholders(lint.span, segment).some((placeholder) => placeholder.block === true);
}


/** Whether a char is a word char, as Asciidoctor's `\p{Word}` reads it. */
function isWordChar(char: string | undefined): boolean {
  return char !== undefined && /[\p{L}\p{N}_]/u.test(char);
}

/** Whether a char is a space or a line edge (absent). */
function isSpaceOrEdge(char: string | undefined): boolean {
  return char === undefined || /\s/.test(char);
}

/**
 * Whether a dash or ellipsis lint is about markup Asciidoctor replaces with that very character: `...`
 * always renders an ellipsis, and `--` an em dash between spaces (or a line edge) or between two word
 * characters. A `---` or an option's `--sort` stays as written, so those lints stand.
 */
function rendersAsReplacement(lint: Pick<EngineLint, 'rule' | 'span'>, text: string): boolean {
  const marks = text.slice(lint.span.start, lint.span.end);
  if (lint.rule === ELLIPSIS_RULE) return marks === '...';
  if (lint.rule !== DASHES_RULE || marks !== '--') return false;
  const before = text[lint.span.start - 1];
  const after = text[lint.span.end];
  return (isSpaceOrEdge(before) && isSpaceOrEdge(after)) || (isWordChar(before) && isWordChar(after));
}

/** True when every non-space character of `span` belongs to a placeholder noun. */
function onlyPlaceholders(span: EngineLint['span'], segment: ProseSegment): boolean {
  const placeholders = segment.placeholders ?? [];
  if (placeholders.length === 0 || span.end <= span.start) return false;
  for (let index = span.start; index < span.end; index++) {
    if (/\s/.test(segment.text[index] ?? '')) continue;
    if (!placeholders.some((placeholder) => index >= placeholder.start && index < placeholder.end)) return false;
  }
  return true;
}

/** True when the document range `span` maps to holds markup that no character of the span shows. */
function coversHiddenText(span: EngineLint['span'], segment: ProseSegment): boolean {
  return (segment.hidden ?? []).some((index) => index > span.start && index < span.end);
}

/**
 * The placeholder nouns `span` shares at least one character with. The space extraction inserts before
 * a noun maps onto the construct's first character, as the noun's own first letter does, so it counts as
 * part of the noun: a fix ending on it would reach into the construct.
 */
function touchedPlaceholders(span: EngineLint['span'], segment: ProseSegment): PlaceholderSpan[] {
  return (segment.placeholders ?? []).filter((placeholder) => {
    let start = placeholder.start;
    while (start > 0 && segment.map[start - 1] === segment.map[placeholder.start]) start--;
    return span.start < placeholder.end && start < span.end;
  });
}
