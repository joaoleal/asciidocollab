import { EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { resolveRenderedAttributeScopesAt } from '@asciidocollab/asciidoc-core';
import { createFileDropHandler } from '@/lib/codemirror/editor-dom-handlers';

/** Drops a file from the tree onto the editor, as the tree's drag payload carries it. */
function dropTreeFile(view: EditorView, path: string): void {
  const event = new Event('drop', { bubbles: true, cancelable: true });
  Object.defineProperty(event, 'dataTransfer', {
    value: { getData: (type: string) => (type === 'application/x-asciidoc-node' ? JSON.stringify({ path }) : '') },
  });
  view.contentDOM.dispatchEvent(event);
}

/** The attributes at a position as Asciidoctor renders it, under the project imagesdir render option `proj`. */
function attributesUnderProjectImagesdir(position: number, content: string): ReadonlyMap<string, string> {
  return resolveRenderedAttributeScopesAt(content, [position], { projectDefaults: new Map([['imagesdir', 'proj']]) })[0];
}

describe('createFileDropHandler', () => {
  let view: EditorView;

  beforeEach(() => {
    const parent = document.createElement('div');
    document.body.append(parent);
    view = new EditorView({
      state: EditorState.create({ doc: '= Book\n', extensions: [createFileDropHandler()] }),
      parent,
    });
    // jsdom lays nothing out, so the drop lands at the caret.
    jest.spyOn(view, 'posAtCoords').mockReturnValue(null);
    view.dispatch({ selection: { anchor: view.state.doc.length } });
  });

  afterEach(() => {
    view.destroy();
    document.body.replaceChildren();
  });

  it('inserts the macro for a file a reference can name', () => {
    dropTreeFile(view, 'shots/pic.png');

    expect(view.state.doc.toString()).toBe('= Book\nimage::shots/pic.png[pic]');
  });

  it('inserts nothing for a name no reference can hold, and says why at the drop position', () => {
    dropTreeFile(view, 'shots/a%20b.png');

    expect(view.state.doc.toString()).toBe('= Book\n');
    const notice = document.querySelector('[role="status"]');
    expect(notice?.textContent).toContain('No document can refer to shots/a%20b.png');

    view.dispatch({ changes: { from: 0, insert: 'x' } });
    expect(document.querySelector('[role="status"]')).toBeNull();
  });

  it('writes the target against the imagesdir in effect where the file lands', () => {
    // As Asciidoctor renders it: the project's imagesdir render option, replaced by `:imagesdir: a`
    // above the drop point; the `:imagesdir: c` below it does not reach the dropped macro.
    view.destroy();
    const parent = document.createElement('div');
    document.body.append(parent);
    view = new EditorView({
      state: EditorState.create({
        doc: ':imagesdir: a\n\n\n:imagesdir: c\n',
        extensions: [createFileDropHandler(() => 'main.adoc', attributesUnderProjectImagesdir)],
      }),
      parent,
    });
    jest.spyOn(view, 'posAtCoords').mockReturnValue(null);
    view.dispatch({ selection: { anchor: ':imagesdir: a\n\n'.length } });

    dropTreeFile(view, 'a/pic.png');

    expect(view.state.doc.toString()).toBe(':imagesdir: a\n\nimage::pic.png[pic]\n:imagesdir: c\n');
  });
});
