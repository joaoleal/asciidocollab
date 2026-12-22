import type { ProjectSnapshot } from '@asciidocollab/asciidoc-pdf';
import { DOCUMENT_TEXT_CHARACTERS, documentTextOf } from '@/lib/pdf/document-text';

/** A snapshot of `files` rendered from `main.adoc`. */
function snapshotOf(files: Record<string, string>, attributes: Record<string, string> = {}): ProjectSnapshot {
  return { files, binaryAssets: {}, rootPath: 'main.adoc', openPath: 'main.adoc', fontPaths: [], attributes };
}

const DIAGRAM = '[mermaid]\n----\ngraph TD; A-->B;\n----\n';

describe('documentTextOf', () => {
  it('is the root text unchanged when no file holds a diagram', () => {
    const root = '= Main\n\ninclude::chapter.adoc[]\n';
    const { text, originOf } = documentTextOf(snapshotOf({ 'main.adoc': root, 'chapter.adoc': 'Text.\n' }));
    expect(text).toBe(root);
    expect(originOf(3)).toEqual({ path: 'main.adoc', line: 3 });
  });

  it('is the root text unchanged when a file only mentions mermaid in its prose', () => {
    const root = '= Main\n\ninclude::chapter.adoc[]\n';
    expect(documentTextOf(snapshotOf({ 'main.adoc': root, 'chapter.adoc': 'Mermaid draws diagrams.\n' })).text).toBe(root);
  });

  it('is the root text unchanged when the root includes nothing', () => {
    const root = `= Main\n\n${DIAGRAM}`;
    expect(documentTextOf(snapshotOf({ 'main.adoc': root, 'chapter.adoc': DIAGRAM })).text).toBe(root);
  });

  it('holds the source of a diagram the root takes from another file', () => {
    const { text } = documentTextOf(snapshotOf({
      'main.adoc': '= Main\n\n[mermaid]\n----\ninclude::flow.mmd[]\n----\n',
      'flow.mmd': 'graph TD; A-->B;\n',
    }));
    expect(text).toContain('graph TD; A-->B;');
    expect(text).not.toContain('include::');
  });

  it('holds an included diagram, traced back to its own file and line', () => {
    const { text, originOf } = documentTextOf(
      snapshotOf({ 'main.adoc': '= Main\n\ninclude::chapter.adoc[]\n', 'chapter.adoc': `Text.\n\n${DIAGRAM}` }),
    );
    expect(text).toContain(DIAGRAM.trimEnd());
    const line = text.split('\n').indexOf('[mermaid]') + 1;
    expect(originOf(line)).toEqual({ path: 'chapter.adoc', line: 3 });
  });

  it('gates an include on the render attributes, as the worker does', () => {
    const files = { 'main.adoc': 'ifdef::full[]\ninclude::chapter.adoc[]\nendif::[]\n', 'chapter.adoc': DIAGRAM };
    expect(documentTextOf(snapshotOf(files)).text).not.toContain('graph TD');
    expect(documentTextOf(snapshotOf(files, { full: '' })).text).toContain('graph TD');
  });

  it('reads a soft-default render option by its value', () => {
    const files = { 'main.adoc': 'ifdef::doctype-book[]\ninclude::chapter.adoc[]\nendif::[]\n', 'chapter.adoc': DIAGRAM };
    expect(documentTextOf(snapshotOf(files, { doctype: 'book@' })).text).toContain('graph TD');
  });

  it('takes no more of the includes than the main thread can afford to assemble', () => {
    const big = 'x'.repeat(Math.ceil(DOCUMENT_TEXT_CHARACTERS / 2));
    const { text } = documentTextOf(snapshotOf({
      'main.adoc': `include::big.adoc[]\ninclude::big.adoc[]\ninclude::big.adoc[]\n${DIAGRAM}`,
      'big.adoc': big,
    }));
    expect(text.length).toBeLessThan(DOCUMENT_TEXT_CHARACTERS + 1000);
    expect(text).toContain('graph TD; A-->B;');
  });

  it('is empty when the root file is missing', () => {
    expect(documentTextOf(snapshotOf({})).text).toBe('');
  });
});
