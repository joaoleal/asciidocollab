import {
  computeEdits,
  nameMatcher,
  hasConflictingDefinition,
  extractSymbols,
} from '../../../src/use-cases/content/rename-symbol-rewrite';
import { applyEdits } from '../../../src/use-cases/content/rewrite-file';

/**
 * Direct unit coverage for the pure rename-rewrite core. These cases also pin the
 * anchor↔section-id interaction: a code review flagged that renaming an anchor whose id collides
 * with a section heading might rewrite `<<id>>` references without updating the heading. That does
 * not happen because (a) an explicit-id heading (`[#id]` / `[[id]]`) is extracted as an ANCHOR
 * symbol too, so the definition pass rewrites it and the section's id follows; and (b) an
 * auto-generated section id always begins with `_`, which an anchor name (`[A-Za-z]…`) can never
 * match — so a non-underscore anchor rename cannot collide with an auto-id. These tests guard both.
 */
describe('computeEdits / applyEdits', () => {
  test('renames an anchor definition and its reference', () => {
    const content = '[[intro]]\nText\n\nSee <<intro>>.\n';
    const symbols = extractSymbols('', content);
    const result = applyEdits(content, computeEdits('anchor', 'intro', 'overview', content, symbols, nameMatcher('anchor', 'intro')));
    expect(result).toBe('[[overview]]\nText\n\nSee <<overview>>.\n');
  });

  test('renames an attribute definition and its references (case-insensitive)', () => {
    const content = ':Ver: 1\n\nVersion {ver} / {Ver}.\n';
    const symbols = extractSymbols('', content);
    const result = applyEdits(content, computeEdits('attribute', 'Ver', 'rel', content, symbols, nameMatcher('attribute', 'Ver')));
    expect(result).toBe(':rel: 1\n\nVersion {rel} / {rel}.\n');
  });

  test('renaming an anchor that backs a section id (explicit [#id]) updates both the id and the xref', () => {
    const content = '[#intro]\n== Introduction\n\nSee <<intro>>.\n';
    const symbols = extractSymbols('', content);
    const result = applyEdits(content, computeEdits('anchor', 'intro', 'overview', content, symbols, nameMatcher('anchor', 'intro')));
    expect(result).toBe('[#overview]\n== Introduction\n\nSee <<overview>>.\n');
    expect(result).not.toContain('<<intro>>');
  });

  test('a cross-file xref target keeps its file prefix when the fragment id is renamed', () => {
    const content = 'See xref:book.adoc#intro[here] and <<intro>>.\n';
    const symbols = extractSymbols('', content);
    const result = applyEdits(content, computeEdits('anchor', 'intro', 'overview', content, symbols, nameMatcher('anchor', 'intro')));
    expect(result).toContain('xref:book.adoc#overview[here]');
    expect(result).toContain('<<overview>>');
  });

  test('a name that reads like the macro it stands in is renamed, not the macro', () => {
    const anchors = 'anchor:ref[] anchor:anchor[] See xref:ref[ref], xref:x[] and xref:anchor[].\n';
    const renameAnchor = (content: string, from: string) =>
      applyEdits(content, computeEdits('anchor', from, 'new', content, extractSymbols('', content), nameMatcher('anchor', from)));
    expect(renameAnchor(anchors, 'ref')).toBe('anchor:new[] anchor:anchor[] See xref:new[ref], xref:x[] and xref:anchor[].\n');
    expect(renameAnchor('[[:x]]\n<<:x>> xref::x[] anchor::x[]\n', ':x')).toBe('[[new]]\n<<new>> xref:new[] anchor:new[]\n');
    expect(renameAnchor(anchors, 'x')).toBe('anchor:ref[] anchor:anchor[] See xref:ref[ref], xref:new[] and xref:anchor[].\n');
    expect(renameAnchor(anchors, 'anchor')).toBe('anchor:ref[] anchor:new[] See xref:ref[ref], xref:x[] and xref:new[].\n');

    const attributes = '{set:set:1}{set}\n';
    const result = applyEdits(attributes, computeEdits('attribute', 'set', 'new', attributes, extractSymbols('', attributes), nameMatcher('attribute', 'set')));
    expect(result).toBe('{set:new:1}{new}\n');
  });

  test('renaming onto an existing (explicit) section id is detected as a conflict', () => {
    const content = '[#target]\n== Target\n\n[[src]]\ntext\n';
    const symbols = extractSymbols('', content);
    expect(
      hasConflictingDefinition(symbols, 'anchor', nameMatcher('anchor', 'target'), nameMatcher('anchor', 'src')),
    ).toBe(true);
  });
});
