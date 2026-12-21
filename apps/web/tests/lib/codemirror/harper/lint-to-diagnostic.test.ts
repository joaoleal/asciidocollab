import { isReportableLint, lintToDiagnostic } from '@/lib/codemirror/harper/lint-to-diagnostic';
import { GRAMMAR_CATEGORY_MARK_CLASS } from '@/lib/codemirror/harper/category-colors';
import type { EngineLint } from '@/lib/codemirror/harper/harper-engine';
import type { ProseSegment } from '@/lib/codemirror/prose-segments';

/** A segment whose text starts at document offset 100 (identity map shifted by 100). */
function segmentAt(text: string, base: number): ProseSegment {
  return { text, map: [...text].map((_char, index) => base + index) };
}

function lint(overrides: Partial<EngineLint> & Pick<EngineLint, 'span'>): EngineLint {
  return {
    kind: 'Grammar',
    // Every lint the engine hands out names the rule that produced it (it comes from `organizedLints`),
    // so a fixture without one is not a lint the engine could have produced.
    rule: 'SomeRule',
    message: 'Something is off.',
    suggestions: [],
    ...overrides,
  };
}

describe('lintToDiagnostic', () => {
  test('maps a segment-local span to an absolute document range', () => {
    const segment = segmentAt('a bad line', 100);
    const diagnostic = lintToDiagnostic(lint({ span: { start: 2, end: 5 }, kind: 'Spelling' }), segment);
    // "bad" is at segment offsets 2..5, so document offsets 102..105.
    expect(diagnostic.from).toBe(102);
    expect(diagnostic.to).toBe(105);
  });

  test('carries the lint message and an info severity', () => {
    const segment = segmentAt('a bad line', 0);
    const diagnostic = lintToDiagnostic(lint({ span: { start: 2, end: 5 }, message: '“bad” is a typo.' }), segment);
    expect(diagnostic.message).toBe('“bad” is a typo.');
    expect(diagnostic.severity).toBe('info');
  });

  test('tags the diagnostic with its category and the matching mark class', () => {
    const segment = segmentAt('a bad line', 0);
    const spelling = lintToDiagnostic(lint({ span: { start: 2, end: 5 }, kind: 'Typo' }), segment);
    expect(spelling.category).toBe('spelling');
    expect(spelling.markClass).toBe(GRAMMAR_CATEGORY_MARK_CLASS.spelling);

    const style = lintToDiagnostic(lint({ span: { start: 0, end: 1 }, kind: 'Redundancy' }), segment);
    expect(style.category).toBe('style');
    expect(style.markClass).toBe(GRAMMAR_CATEGORY_MARK_CLASS.style);
  });

  // CodeMirror renders `source` beneath the message in its lint tooltip, so it is what the reader sees
  // when hovering an underline. It used to read "harper", which names the engine every issue comes from
  // and so tells the reader nothing; it now names the rule that fired, matching the chip the Writing
  // Issues panel shows and the key the Rules tab lists.
  test('names the rule that fired, so the tooltip and the panel agree', () => {
    const segment = segmentAt('a bad line', 0);
    const diagnostic = lintToDiagnostic(
      lint({ span: { start: 2, end: 5 }, rule: 'SentenceCapitalization' }),
      segment,
    );
    expect(diagnostic.source).toBe('SentenceCapitalization');
  });

  test('falls back to naming the engine when the lint names no rule', () => {
    // Honest rather than blank: "it came from Harper, but not which check".
    const segment = segmentAt('a bad line', 0);
    const diagnostic = lintToDiagnostic(lint({ span: { start: 2, end: 5 }, rule: '' }), segment);
    expect(diagnostic.source).toBe('harper');
  });
});

// A placeholder noun stands for a construct the author wrote (`code`, {attr}, <<xref>>). A lint about
// the noun alone is about our stand-in, and a fix that rewrites it would overwrite the construct.
describe('lints that touch a placeholder', () => {
  const placeholderSegment: ProseSegment = { ...segmentAt('Run Code Code now.', 0), placeholders: [{ start: 4, end: 8 }, { start: 9, end: 13 }] };

  test('a lint about placeholders alone is not reported', () => {
    expect(isReportableLint(lint({ span: { start: 4, end: 13 }, kind: 'Repetition' }), placeholderSegment)).toBe(false);
    expect(isReportableLint(lint({ span: { start: 4, end: 8 }, kind: 'Spelling' }), placeholderSegment)).toBe(false);
  });

  test('a lint that only inserts after a placeholder is still reported', () => {
    const insert = lint({ span: { start: 9, end: 13 }, suggestions: [{ text: ',', kind: 'insert-after' }] });
    expect(isReportableLint(insert, placeholderSegment)).toBe(true);
  });

  test('a lint reaching into prose is reported', () => {
    expect(isReportableLint(lint({ span: { start: 9, end: 17 } }), placeholderSegment)).toBe(true);
  });

  test('a fix that would rewrite a placeholder is not offered, and the lint keeps its identity', () => {
    const original = lint({
      span: { start: 9, end: 17 },
      suggestions: [{ text: 'Code', kind: 'replace' }, { text: '', kind: 'remove' }, { text: '!', kind: 'insert-after' }],
    });
    const diagnostic = lintToDiagnostic(original, placeholderSegment);
    expect(diagnostic.grammarSuggestions).toEqual([{ text: '!', kind: 'insert-after' }]);
    expect(diagnostic.actions).toHaveLength(1);
    expect(diagnostic.grammarLint).toBe(original);
  });

  test('a fix inside prose is still offered', () => {
    const diagnostic = lintToDiagnostic(lint({ span: { start: 14, end: 17 }, suggestions: [{ text: 'then', kind: 'replace' }] }), placeholderSegment);
    expect(diagnostic.grammarSuggestions).toEqual([{ text: 'then', kind: 'replace' }]);
  });
});

describe('isReportableLint on fragments', () => {
  const fragment: ProseSegment = { ...segmentAt('javascript is required', 0), fragment: true };

  test('a lowercase opening word of a fragment is not a sentence-capitalisation error', () => {
    expect(isReportableLint(lint({ span: { start: 0, end: 10 }, kind: 'Capitalization', rule: 'SentenceCapitalization' }), fragment)).toBe(false);
  });

  test('another capitalisation rule on the opening word of a fragment is still reported', () => {
    expect(isReportableLint(lint({ span: { start: 0, end: 10 }, kind: 'Capitalization', rule: 'OrthographicConsistency' }), fragment)).toBe(true);
  });
});

// A display formula's placeholder ends on the formula's closing fence, so text inserted after it would
// land on the fence line and leave the block unclosed.
describe('lints that touch a display formula placeholder', () => {
  const formulaSegment: ProseSegment = { ...segmentAt('It takes Code seconds.', 0), placeholders: [{ start: 9, end: 13, block: true }] };

  test('offer no fix at all', () => {
    const diagnostic = lintToDiagnostic(lint({ span: { start: 3, end: 13 }, suggestions: [{ text: ',', kind: 'insert-after' }] }), formulaSegment);
    expect(diagnostic.grammarSuggestions).toEqual([]);
    expect(diagnostic.actions).toEqual([]);
  });

  test('are not reported when they are about the formula alone, even with an insert fix', () => {
    expect(isReportableLint(lint({ span: { start: 9, end: 13 }, suggestions: [{ text: ',', kind: 'insert-after' }] }), formulaSegment)).toBe(false);
  });
});

// `_word_{attr} rest`: the emphasis marks are dropped, so a separator space is inserted before the
// placeholder, and it maps onto the construct's first character (`{`).
describe('a lint ending on the space inserted before a placeholder', () => {
  const segment: ProseSegment = {
    text: 'word Code rest',
    map: [1, 2, 3, 4, 6, 6, 7, 8, 11, 12, 13, 14, 15, 16],
    placeholders: [{ start: 5, end: 9 }],
  };

  test('offers no fix that would overwrite the construct', () => {
    const diagnostic = lintToDiagnostic(lint({ span: { start: 0, end: 5 }, suggestions: [{ text: 'words', kind: 'replace' }] }), segment);
    expect(diagnostic.to).toBe(7);
    expect(diagnostic.grammarSuggestions).toEqual([]);
  });

  test('offers no insert fix, which would land inside the construct', () => {
    const diagnostic = lintToDiagnostic(lint({ span: { start: 0, end: 5 }, suggestions: [{ text: ',', kind: 'insert-after' }] }), segment);
    expect(diagnostic.grammarSuggestions).toEqual([]);
  });

  test('offers no insert fix for a span ending partway into the noun', () => {
    const diagnostic = lintToDiagnostic(lint({ span: { start: 0, end: 6 }, suggestions: [{ text: ',', kind: 'insert-after' }] }), segment);
    expect(diagnostic.grammarSuggestions).toEqual([]);
  });

  test('still offers an insert fix for a span ending with the noun', () => {
    const diagnostic = lintToDiagnostic(lint({ span: { start: 0, end: 9 }, suggestions: [{ text: ',', kind: 'insert-after' }] }), segment);
    expect(diagnostic.grammarSuggestions).toEqual([{ text: ',', kind: 'insert-after' }]);
  });

  test('still offers a fix that ends before it', () => {
    const diagnostic = lintToDiagnostic(lint({ span: { start: 0, end: 4 }, suggestions: [{ text: 'words', kind: 'replace' }] }), segment);
    expect(diagnostic.grammarSuggestions).toEqual([{ text: 'words', kind: 'replace' }]);
  });
});

// `*The* the cat.` reads `The the cat.`: the bold marks are dropped, so a span over `The the` maps to a
// document range holding the closing `*`. A fix rewriting that range would delete the mark.
describe('a lint over markup the checker did not see', () => {
  const segment: ProseSegment = { text: 'The the cat.', map: [1, 2, 3, 5, 6, 7, 8, 9, 10, 11, 12, 13], hidden: [3] };

  test('offers only fixes that insert after it', () => {
    const diagnostic = lintToDiagnostic(lint({
      span: { start: 0, end: 7 },
      suggestions: [{ text: 'The', kind: 'replace' }, { text: '', kind: 'remove' }, { text: ',', kind: 'insert-after' }],
    }), segment);
    expect(diagnostic.grammarSuggestions).toEqual([{ text: ',', kind: 'insert-after' }]);
  });

  test('keeps every fix for a span of plain text', () => {
    const diagnostic = lintToDiagnostic(lint({ span: { start: 4, end: 11 }, suggestions: [{ text: 'the dog', kind: 'replace' }] }), segment);
    expect(diagnostic.grammarSuggestions).toEqual([{ text: 'the dog', kind: 'replace' }]);
  });
});

// `The  the cat.`: extraction collapses the double space, so the map skips a space, which hides nothing.
describe('a lint over spacing the checker collapsed', () => {
  const segment: ProseSegment = { text: 'The the cat.', map: [0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11, 12] };

  test('keeps every fix', () => {
    const diagnostic = lintToDiagnostic(lint({ span: { start: 0, end: 7 }, suggestions: [{ text: 'The', kind: 'replace' }] }), segment);
    expect(diagnostic.grammarSuggestions).toEqual([{ text: 'The', kind: 'replace' }]);
  });
});

/** The lint the engine reports for `marks` found at `at` in `text`, with its segment. */
function replacementLint(rule: string, text: string, marks: string, at = text.indexOf(marks)) {
  return { lint: lint({ rule, span: { start: at, end: at + marks.length } }), segment: segmentAt(text, 0) };
}

describe('isReportableLint — AsciiDoc typographic replacements', () => {
  test.each([
    ['a spaced double hyphen', 'This is it -- really.'],
    ['a double hyphen between words', 'The read--write path.'],
    ['a double hyphen ending the line', 'And so --'],
  ])('%s renders an em dash, so the dash lint is dropped', (_label, text) => {
    const { lint: dashes, segment } = replacementLint('Dashes', text, '--');
    expect(isReportableLint(dashes, segment)).toBe(false);
  });

  test.each([
    ['a triple hyphen, which stays as written', 'A dash---here.', '---'],
    ['a command-line option', 'Run it with --sort lag.', '--'],
  ])('%s keeps the dash lint', (_label, text, marks) => {
    const { lint: dashes, segment } = replacementLint('Dashes', text, marks);
    expect(isReportableLint(dashes, segment)).toBe(true);
  });

  test('three dots render an ellipsis, so the ellipsis lint is dropped', () => {
    const { lint: ellipsis, segment } = replacementLint('UseEllipsisCharacter', 'And then... done.', '...');
    expect(isReportableLint(ellipsis, segment)).toBe(false);
  });
});
