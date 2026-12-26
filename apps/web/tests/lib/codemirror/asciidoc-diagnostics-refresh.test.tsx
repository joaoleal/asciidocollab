import { diagnosticCount, forceLinting, linter } from '@codemirror/lint';
import { EditorView } from '@codemirror/view';
import { asciidocDiagnostics, refreshDiagnosticsEffect } from '@/lib/codemirror/asciidoc-diagnostics';
import { buildProjectSymbolIndex, type ProjectSymbolIndex } from '@/lib/codemirror/asciidoc-symbol-index';

const CONTENT = '----\ninclude::code.adoc[]\n';

/** The index of a project whose main file is open and includes `code.adoc`. */
const indexWith = (code: string): ProjectSymbolIndex => buildProjectSymbolIndex('open', (id) => ({ open: CONTENT, 'code.adoc': code })[id] ?? null, (_from, target) => target);

/** Lets the checks that are due run, and their results arrive. */
async function settle(view: EditorView): Promise<void> {
  await jest.advanceTimersByTimeAsync(1000);
  forceLinting(view);
  await jest.advanceTimersByTimeAsync(0);
}

describe('the diagnostics of an editor whose project changes', () => {
  beforeEach(() => { jest.useFakeTimers(); });
  afterEach(() => { jest.useRealTimers(); });

  it('are shown again only where they are others than before', async () => {
    let index = indexWith('run\n');
    const spelling = jest.fn(() => []);
    const view = new EditorView({ doc: CONTENT, extensions: [asciidocDiagnostics(() => index), linter(spelling)] });
    await settle(view);
    expect(diagnosticCount(view.state)).toBe(1);
    expect(spelling).toHaveBeenCalledTimes(1);

    index = indexWith('walk\n');
    view.dispatch({ effects: refreshDiagnosticsEffect.of(null) });
    await settle(view);
    expect(spelling).toHaveBeenCalledTimes(1);

    index = indexWith('run\n----\n');
    view.dispatch({ effects: refreshDiagnosticsEffect.of(null) });
    await settle(view);
    expect(diagnosticCount(view.state)).toBe(0);
    expect(spelling).toHaveBeenCalledTimes(2);
    view.destroy();
  });

  it('are found again once the project has not changed for a while', async () => {
    const getIndex = jest.fn(() => indexWith('run\n'));
    const view = new EditorView({ doc: CONTENT, extensions: [asciidocDiagnostics(getIndex)] });
    await settle(view);
    getIndex.mockClear();
    for (let change = 0; change < 5; change += 1) {
      view.dispatch({ effects: refreshDiagnosticsEffect.of(null) });
      jest.advanceTimersByTime(100);
    }
    expect(getIndex).not.toHaveBeenCalled();
    jest.advanceTimersByTime(1000);
    expect(getIndex).toHaveBeenCalledTimes(1);

    view.dispatch({ effects: refreshDiagnosticsEffect.of(null) });
    view.destroy();
    jest.advanceTimersByTime(1000);
    expect(getIndex).toHaveBeenCalledTimes(1);
  });

  it('are left to the check of an edit that comes after the change of the project', async () => {
    const getIndex = jest.fn(() => indexWith('run\n'));
    const view = new EditorView({ doc: CONTENT, extensions: [asciidocDiagnostics(getIndex)] });
    await settle(view);
    getIndex.mockClear();
    view.dispatch({ effects: refreshDiagnosticsEffect.of(null) });
    jest.advanceTimersByTime(500);
    view.dispatch({ changes: { from: 0, insert: 'text\n\n' } });
    jest.advanceTimersByTime(500);
    expect(getIndex).not.toHaveBeenCalled();
    await settle(view);
    expect(getIndex).toHaveBeenCalledTimes(1);
    expect(diagnosticCount(view.state)).toBe(1);
    view.destroy();
  });

  it('wait for the check an edit has asked for already', async () => {
    let index = indexWith('run\n');
    const view = new EditorView({ doc: CONTENT, extensions: [asciidocDiagnostics(() => index)] });
    await settle(view);
    view.dispatch({ changes: { from: 0, insert: 'text\n\n' } });
    index = indexWith('run\n----\n');
    view.dispatch({ effects: refreshDiagnosticsEffect.of(null) });
    await settle(view);
    expect(diagnosticCount(view.state)).toBe(0);
    view.destroy();
  });
});
