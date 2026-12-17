import { EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { createFileDropHandler } from '@/lib/codemirror/editor-dom-handlers';

/** Drops a file from the tree onto the editor, as the tree's drag payload carries it. */
function dropTreeFile(view: EditorView, path: string): void {
  const event = new Event('drop', { bubbles: true, cancelable: true });
  Object.defineProperty(event, 'dataTransfer', {
    value: { getData: (type: string) => (type === 'application/x-asciidoc-node' ? JSON.stringify({ path }) : '') },
  });
  view.contentDOM.dispatchEvent(event);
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
});
