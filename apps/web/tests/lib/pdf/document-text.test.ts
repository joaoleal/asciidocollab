import type { ProjectSnapshot } from '@asciidocollab/asciidoc-pdf';
import { documentTextOf } from '@/lib/pdf/document-text';

/** A snapshot of `files` rendered from `main.adoc`. */
function snapshotOf(files: Record<string, string>, attributes: Record<string, string> = {}): ProjectSnapshot {
  return { files, binaryAssets: {}, rootPath: 'main.adoc', openPath: 'main.adoc', fontPaths: [], attributes };
}

const DIAGRAM = '[mermaid]\n----\ngraph TD; A-->B;\n----\n';

describe('documentTextOf', () => {
  it('is the root text unchanged when no other file holds a diagram', () => {
    const root = `= Main\n\n${DIAGRAM}\ninclude::chapter.adoc[]\n`;
    const { text, originOf } = documentTextOf(snapshotOf({ 'main.adoc': root, 'chapter.adoc': 'Text.\n' }));
    expect(text).toBe(root);
    expect(originOf(3)).toEqual({ path: 'main.adoc', line: 3 });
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

  it('is empty when the root file is missing', () => {
    expect(documentTextOf(snapshotOf({})).text).toBe('');
  });
});
