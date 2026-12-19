import type { ComponentProps } from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { EditorView } from '@codemirror/view';
import { language } from '@codemirror/language';
import { ConflictMergeEditor } from '@/components/git/conflict-merge-editor';
import { getConflictStages } from '@/lib/api/git';
import type { ConflictStagesDto } from '@asciidocollab/shared';
import { conflictSideLabels } from '@/lib/git/conflict-side-labels';

/** Placeholder for a deferred handle before its promise executor assigns the real one. */
const noop = () => undefined;

jest.mock('@/lib/api/git', () => ({
  getConflictStages: jest.fn(),
}));

const mockGetConflictStages = jest.mocked(getConflictStages);

function file(...lines: string[]): string {
  return lines.map((line) => `${line}\n`).join('');
}

/** One true conflict (line 2) and one change only "theirs" made (the appended last line). */
const STAGES: ConflictStagesDto = {
  base: file('= Title', 'base line', 'middle'),
  ours: file('= Title', 'ours line', 'middle'),
  theirs: file('= Title', 'theirs line', 'middle', 'theirs appended'),
  isBinary: false,
  version: 'v1',
};

beforeEach(() => {
  jest.clearAllMocks();
});

function renderEditor(overrides: Partial<ComponentProps<typeof ConflictMergeEditor>> = {}) {
  const onSave = overrides.onSave ?? jest.fn();
  const onCancel = overrides.onCancel ?? jest.fn();
  render(
    <ConflictMergeEditor
      projectId="proj1"
      path={overrides.path ?? 'a.adoc'}
      sideLabels={overrides.sideLabels}
      onDirtyChange={overrides.onDirtyChange}
      onSave={onSave}
      onCancel={onCancel}
    />,
  );
  return { onSave, onCancel };
}

/** The CodeMirror view behind a pane's labelled editable/read-only content. */
function pane(name: RegExp): EditorView {
  const view = EditorView.findFromDOM(screen.getByRole('textbox', { name }));
  if (!view) throw new Error(`no editor for ${String(name)}`);
  return view;
}

const PULL_LABELS = conflictSideLabels('PULL', 'main');

/** The connector overlay between two panes: `left` sits between ours and the result, `right` between the result and theirs. */
function gutter(side: 'left' | 'right'): HTMLElement {
  return screen.getByTestId(`merge-connectors-${side}`);
}

async function loaded(): Promise<void> {
  await waitFor(() => expect(screen.getByRole('textbox', { name: /result/i })).toBeInTheDocument());
}

describe('ConflictMergeEditor loading', () => {
  it('shows a loading state, then three panes once stages resolve', async () => {
    mockGetConflictStages.mockResolvedValue(STAGES);
    renderEditor();

    expect(screen.getByText(/loading merge editor/i)).toBeInTheDocument();
    await loaded();
    expect(pane(/ours/i).state.doc.toString()).toBe(STAGES.ours);
    expect(pane(/theirs/i).state.doc.toString()).toBe(STAGES.theirs);
    expect(mockGetConflictStages).toHaveBeenCalledWith('proj1', 'a.adoc');
  });

  it('shows an error state on an HTTP failure, not stuck on loading', async () => {
    mockGetConflictStages.mockRejectedValue(new Error('boom'));
    renderEditor();

    await waitFor(() => expect(screen.queryByText(/loading merge editor/i)).not.toBeInTheDocument());
    expect(screen.getByRole('alert')).toHaveTextContent(/couldn't load/i);
  });

  it('shows an error state on a network failure, not stuck on loading', async () => {
    mockGetConflictStages.mockRejectedValue(new TypeError('Failed to fetch'));
    renderEditor();

    await waitFor(() => expect(screen.queryByText(/loading merge editor/i)).not.toBeInTheDocument());
    expect(screen.getByRole('alert')).toHaveTextContent(/couldn't load/i);
  });

  it('shows binary guidance with no editor for a binary conflict', async () => {
    mockGetConflictStages.mockResolvedValue({ base: null, ours: '', theirs: '', isBinary: true, version: 'v1' });
    renderEditor({ path: 'logo.png' });

    await waitFor(() => expect(screen.getByText(/binary file/i)).toBeInTheDocument());
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
  });

  it('shows modify/delete guidance with no editor when "ours" deleted the file', async () => {
    mockGetConflictStages.mockResolvedValue({ base: 'base text', ours: null, theirs: 'theirs text', isBinary: false, version: 'v1' });
    renderEditor({ path: 'gone.adoc' });

    await waitFor(() => expect(screen.getByText(/modified on one side and deleted on the other/i)).toBeInTheDocument());
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
  });

  it('shows modify/delete guidance with no editor when "theirs" deleted the file', async () => {
    mockGetConflictStages.mockResolvedValue({ base: 'base text', ours: 'ours text', theirs: null, isBinary: false, version: 'v1' });
    renderEditor({ path: 'gone.adoc' });

    await waitFor(() => expect(screen.getByText(/modified on one side and deleted on the other/i)).toBeInTheDocument());
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
  });

  it('does not render stages that resolve after the editor is gone', async () => {
    let settle: (value: ConflictStagesDto) => void = noop;
    mockGetConflictStages.mockReturnValue(
      new Promise<ConflictStagesDto>((resolve) => {
        settle = resolve;
      }),
    );
    const { unmount } = render(
      <ConflictMergeEditor projectId="proj1" path="a.adoc" onSave={jest.fn()} onCancel={jest.fn()} />,
    );
    expect(screen.getByText(/loading merge editor/i)).toBeInTheDocument();

    unmount();
    await act(async () => {
      settle(STAGES);
    });

    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
  });

  it('does not render a load failure that settles after the editor is gone', async () => {
    let fail: (reason: unknown) => void = noop;
    mockGetConflictStages.mockReturnValue(
      new Promise<ConflictStagesDto>((_resolve, reject) => {
        fail = reject;
      }),
    );
    const { unmount } = render(
      <ConflictMergeEditor projectId="proj1" path="a.adoc" onSave={jest.fn()} onCancel={jest.fn()} />,
    );

    unmount();
    await act(async () => {
      fail(new TypeError('Failed to fetch'));
    });

    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });
});

/** What a pane writes beside its first conflict. */
function conflictLabel(name: RegExp): string | undefined {
  return pane(name).dom.querySelector<HTMLElement>('[data-conflict-label]')?.dataset.conflictLabel;
}

describe('ConflictMergeEditor three-way layout', () => {
  it('starts the result from the base with the non-conflicting change already applied', async () => {
    mockGetConflictStages.mockResolvedValue(STAGES);
    renderEditor();
    await loaded();

    expect(pane(/result/i).state.doc.toString()).toBe(file('= Title', 'base line', 'middle', 'theirs appended'));
    expect(screen.getByText('1 conflict remaining')).toBeInTheDocument();
  });

  it('keeps the side panes read-only and the result editable', async () => {
    mockGetConflictStages.mockResolvedValue(STAGES);
    renderEditor();
    await loaded();

    expect(pane(/ours/i).state.readOnly).toBe(true);
    expect(pane(/theirs/i).state.readOnly).toBe(true);
    expect(pane(/result/i).state.readOnly).toBe(false);
  });

  it('names each pane with whose version it holds', async () => {
    mockGetConflictStages.mockResolvedValue(STAGES);
    renderEditor({ sideLabels: PULL_LABELS });
    await loaded();

    expect(screen.getByRole('heading', { name: /yours — main/i })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: /incoming — main on the remote/i })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: /result/i })).toBeInTheDocument();
  });

  it('falls back to generic pane names when no branch labels are given', async () => {
    mockGetConflictStages.mockResolvedValue(STAGES);
    renderEditor();
    await loaded();

    expect(screen.getByRole('heading', { name: /ours/i })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: /theirs/i })).toBeInTheDocument();
  });

  it('highlights the conflict in all three panes', async () => {
    mockGetConflictStages.mockResolvedValue(STAGES);
    renderEditor();
    await loaded();

    expect(pane(/result/i).dom.querySelector('.cm-merge-chunk-unresolved')).toHaveTextContent('base line');
    expect(pane(/ours/i).dom.querySelector('.cm-merge-side-conflict')).toHaveTextContent('ours line');
    expect(pane(/theirs/i).dom.querySelector('.cm-merge-side-conflict')).toHaveTextContent('theirs line');
  });

  it('marks the words that differ inside the conflict, not only its lines, in all three panes', async () => {
    mockGetConflictStages.mockResolvedValue(STAGES);
    renderEditor();
    await loaded();

    expect(pane(/ours/i).dom.querySelector('.cm-diff-added')).toHaveTextContent(/^ours$/);
    expect(pane(/result/i).dom.querySelector('.cm-diff-removed')).toHaveTextContent(/^base$/);
    expect(pane(/theirs/i).dom.querySelector('.cm-diff-added')).toHaveTextContent(/^theirs$/);
  });

  it('numbers the conflict in all three panes, and says in the result where it stands', async () => {
    mockGetConflictStages.mockResolvedValue(STAGES);
    renderEditor();
    await loaded();

    expect([conflictLabel(/ours/i), conflictLabel(/result/i), conflictLabel(/theirs/i)]).toEqual(['Conflict 1', 'Conflict 1 · undecided', 'Conflict 1']);

    fireEvent.click(within(screen.getByRole('toolbar')).getByRole('button', { name: /^mark resolved$/i }));
    expect(conflictLabel(/result/i)).toBe('Conflict 1 ✓ resolved');
  });

  it('gives the conflict one colour in all three panes', async () => {
    mockGetConflictStages.mockResolvedValue(STAGES);
    renderEditor();
    await loaded();

    for (const name of [/ours/i, /result/i, /theirs/i]) {
      expect(pane(name).dom.querySelector('.cm-merge-tone-0')).not.toBeNull();
    }
  });

  it('wraps long lines in all three panes, so no pane ever scrolls sideways', async () => {
    mockGetConflictStages.mockResolvedValue(STAGES);
    renderEditor();
    await loaded();

    // Unwrapped, each pane's content is wider than the pane: anything that scrolls it into view
    // (focusing it, a pointer resting on it) slides it sideways by the gutter's width.
    for (const name of [/ours/i, /result/i, /theirs/i]) {
      expect(pane(name).contentDOM).toHaveClass('cm-lineWrapping');
    }
  });

  it('highlights an AsciiDoc file with the editor language', async () => {
    mockGetConflictStages.mockResolvedValue(STAGES);
    renderEditor();
    await loaded();

    await waitFor(() => {
      for (const name of [/ours/i, /result/i, /theirs/i]) expect(pane(name).state.facet(language)?.name).toBe('asciidoc');
    });
  });
});

describe('ConflictMergeEditor conflict actions', () => {
  it.each([
    [/^use ours$/i, 'ours line\n'],
    [/^use theirs$/i, 'theirs line\n'],
  ])('applies %s from the toolbar to the active conflict', async (name, expected) => {
    mockGetConflictStages.mockResolvedValue(STAGES);
    renderEditor();
    await loaded();

    fireEvent.click(within(screen.getByRole('toolbar')).getByRole('button', { name }));

    expect(pane(/result/i).state.doc.toString()).toBe(`= Title\n${expected}middle\ntheirs appended\n`);
    expect(screen.getByText('All conflicts resolved')).toBeInTheDocument();
  });

  it.each([
    [/^both, ours first$/i, 'ours line\ntheirs line\n'],
    [/^both, theirs first$/i, 'theirs line\nours line\n'],
  ])('applies %s from the "Keep both" menu to the active conflict', async (name, expected) => {
    mockGetConflictStages.mockResolvedValue(STAGES);
    renderEditor();
    await loaded();

    fireEvent.keyDown(screen.getByRole('button', { name: 'Keep both' }), { key: 'Enter' });
    fireEvent.click(screen.getByRole('menuitem', { name }));

    expect(pane(/result/i).state.doc.toString()).toBe(`= Title\n${expected}middle\ntheirs appended\n`);
    expect(screen.getByText('All conflicts resolved')).toBeInTheDocument();
  });

  it('names the side actions after the pane they take from', async () => {
    mockGetConflictStages.mockResolvedValue(STAGES);
    renderEditor({ sideLabels: PULL_LABELS });
    await loaded();

    const toolbar = within(screen.getByRole('toolbar'));
    expect(toolbar.getByRole('button', { name: 'Use incoming' })).toBeInTheDocument();
    const yours = toolbar.getByRole('button', { name: 'Use yours' });
    fireEvent.keyDown(yours, { key: 'Tab' });
    fireEvent.focus(yours);
    expect(await screen.findByRole('tooltip')).toHaveTextContent('Yours — main (left pane)');

    fireEvent.keyDown(toolbar.getByRole('button', { name: 'Keep both' }), { key: 'Enter' });
    expect(screen.getAllByRole('menuitem').map((item) => item.textContent)).toEqual([
      'Both, yours first',
      'Both, incoming first',
    ]);
  });

  it('gives every resolver action an icon of its own, so no two can be mistaken for each other', async () => {
    mockGetConflictStages.mockResolvedValue(STAGES);
    renderEditor();
    await loaded();

    const buttons = within(screen.getByRole('toolbar')).getAllByRole('button');
    expect(buttons.map((button) => button.getAttribute('aria-label') ?? button.textContent)).toEqual([
      'Previous conflict',
      'Next conflict',
      'Use ours',
      'Use theirs',
      'Mark resolved',
      'Keep both',
      'Reset',
    ]);
    const shapes = buttons.map((button) => button.querySelector('svg')?.innerHTML);
    expect(shapes).not.toContain(undefined);
    expect(new Set(shapes).size).toBe(shapes.length);
    expect(screen.getByRole('button', { name: /save merge/i }).querySelector('svg')).not.toBeNull();
  });

  it('marks a conflict resolved, keeping the result text and counting it resolved', async () => {
    mockGetConflictStages.mockResolvedValue(STAGES);
    renderEditor();
    await loaded();

    fireEvent.click(within(screen.getByRole('toolbar')).getByRole('button', { name: /^mark resolved$/i }));

    expect(pane(/result/i).state.doc.toString()).toContain('base line');
    expect(screen.getByText('All conflicts resolved')).toBeInTheDocument();
  });

  it('resets a decided conflict to its original text, unresolved again', async () => {
    mockGetConflictStages.mockResolvedValue(STAGES);
    renderEditor();
    await loaded();
    const toolbar = within(screen.getByRole('toolbar'));
    fireEvent.click(toolbar.getByRole('button', { name: /^use theirs$/i }));
    expect(screen.getByText('All conflicts resolved')).toBeInTheDocument();

    fireEvent.click(toolbar.getByRole('button', { name: /^reset$/i }));

    expect(pane(/result/i).state.doc.toString()).toBe(file('= Title', 'base line', 'middle', 'theirs appended'));
    expect(screen.getByText('1 conflict remaining')).toBeInTheDocument();
  });

  it('navigates between unresolved conflicts', async () => {
    mockGetConflictStages.mockResolvedValue({
      base: file('a', 'b', 'c', 'd', 'e'),
      ours: file('A1', 'b', 'c', 'd', 'E1'),
      theirs: file('A2', 'b', 'c', 'd', 'E2'),
      isBinary: false,
      version: 'v1',
    });
    renderEditor();
    await loaded();
    expect(screen.getByText('2 conflicts remaining')).toBeInTheDocument();
    expect(screen.getByText('Conflict 1 of 2')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /next conflict/i }));
    expect(screen.getByText('Conflict 2 of 2')).toBeInTheDocument();

    fireEvent.click(within(screen.getByRole('toolbar')).getByRole('button', { name: /^use theirs$/i }));
    expect(pane(/result/i).state.doc.toString()).toBe(file('a', 'b', 'c', 'd', 'E2'));
    expect(screen.getByText('1 conflict remaining')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /previous conflict/i }));
    expect(screen.getByText('Conflict 1 of 2')).toBeInTheDocument();
  });

  it('disables navigation and the conflict actions once nothing is left to resolve', async () => {
    mockGetConflictStages.mockResolvedValue({ base: file('a'), ours: file('a', 'b'), theirs: file('a'), isBinary: false, version: 'v1' });
    renderEditor();
    await loaded();

    expect(screen.getByText('No conflicts — the changes merged cleanly')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /next conflict/i })).toBeDisabled();
    expect(within(screen.getByRole('toolbar')).getByRole('button', { name: /^use ours$/i })).toBeDisabled();
  });

  it('reports whether the merge has unsaved work, so the panel can guard switching files', async () => {
    mockGetConflictStages.mockResolvedValue(STAGES);
    const onDirtyChange = jest.fn();
    renderEditor({ onDirtyChange });
    await loaded();
    expect(onDirtyChange).not.toHaveBeenCalledWith(true);

    fireEvent.click(within(screen.getByRole('toolbar')).getByRole('button', { name: /^mark resolved$/i }));
    expect(onDirtyChange).toHaveBeenLastCalledWith(true);

    fireEvent.click(within(screen.getByRole('toolbar')).getByRole('button', { name: /^reset$/i }));
    expect(onDirtyChange).toHaveBeenLastCalledWith(false);
  });
});

describe('ConflictMergeEditor connectors', () => {
  const TWO_CONFLICTS: ConflictStagesDto = {
    base: file('a', 'b', 'c', 'd', 'e'),
    ours: file('A1', 'b', 'c', 'd', 'E1'),
    theirs: file('A2', 'b', 'c', 'd', 'E2'),
    isBinary: false,
    version: 'v1',
  };

  it('draws one ribbon per region in each gutter, coloured by its conflict and marking the active one', async () => {
    mockGetConflictStages.mockResolvedValue(TWO_CONFLICTS);
    renderEditor();
    await loaded();

    // jsdom lays nothing out: give each gutter the box a browser would, then scroll to redraw.
    for (const side of ['left', 'right'] as const) {
      gutter(side).getBoundingClientRect = () => new DOMRect(0, 0, 28, 400);
    }
    fireEvent.scroll(pane(/result/i).scrollDOM);

    for (const side of ['left', 'right'] as const) {
      const ribbons = gutter(side).querySelectorAll('path[data-hunk]');
      expect(ribbons).toHaveLength(2);
      expect(ribbons[0]).toHaveClass('merge-connector-tone-0');
      expect(ribbons[1]).toHaveClass('merge-connector-tone-1');
      expect(ribbons[0]).toHaveAttribute('data-active', 'true');
      expect(ribbons[1]).toHaveAttribute('data-active', 'false');
      // Positioned on the next animation frame, from the panes' own line geometry.
      await waitFor(() => expect(ribbons[0].getAttribute('d')).toMatch(/^M0 /));
    }
  });

  it('makes a conflict active when its ribbon is clicked', async () => {
    mockGetConflictStages.mockResolvedValue(TWO_CONFLICTS);
    renderEditor();
    await loaded();

    fireEvent.click(gutter('right').querySelectorAll('path[data-hunk]')[1]);

    expect(screen.getByText('Conflict 2 of 2')).toBeInTheDocument();
    expect(gutter('left').querySelectorAll('path[data-hunk]')[1]).toHaveAttribute('data-active', 'true');
  });

  it('takes one side for a conflict straight from the gutter arrow beside it', async () => {
    mockGetConflictStages.mockResolvedValue(TWO_CONFLICTS);
    renderEditor({ sideLabels: PULL_LABELS });
    await loaded();

    fireEvent.click(within(gutter('right')).getByRole('button', { name: 'Use incoming for conflict 2' }));
    expect(pane(/result/i).state.doc.toString()).toBe(file('a', 'b', 'c', 'd', 'E2'));

    fireEvent.click(within(gutter('left')).getByRole('button', { name: 'Use yours for conflict 1' }));
    expect(pane(/result/i).state.doc.toString()).toBe(file('A1', 'b', 'c', 'd', 'E2'));
    expect(screen.getByText('All conflicts resolved')).toBeInTheDocument();
    // A decided conflict has nothing left to take: its arrows go away.
    expect(within(gutter('left')).queryByRole('button')).not.toBeInTheDocument();
  });
});

describe('ConflictMergeEditor save', () => {
  it('calls onSave with the result pane text', async () => {
    mockGetConflictStages.mockResolvedValue(STAGES);
    const { onSave } = renderEditor();
    await loaded();

    const result = pane(/result/i);
    act(() => {
      result.dispatch({ changes: { from: 0, to: result.state.doc.length, insert: 'the final merged text' } });
    });
    fireEvent.click(within(screen.getByRole('toolbar')).getByRole('button', { name: /^mark resolved$/i }));
    fireEvent.click(screen.getByRole('button', { name: /save merge/i }));

    await waitFor(() => expect(onSave).toHaveBeenCalledWith('the final merged text', 'v1'));
  });

  it('takes the right text and keeps the line endings when every version has Windows ones', async () => {
    const filler = Array.from({ length: 40 }, (_, index) => `paragraph ${index}`);
    const version = (line: string) => file(...filler, line, 'after').replaceAll('\n', '\r\n');
    mockGetConflictStages.mockResolvedValue({
      base: version('base line'),
      ours: version('ours line'),
      theirs: version('theirs line'),
      isBinary: false,
      version: 'v1',
    });
    const { onSave } = renderEditor();
    await loaded();

    fireEvent.click(screen.getByRole('button', { name: 'Use theirs' }));
    expect(pane(/result/i).state.doc.toString()).toBe(file(...filler, 'theirs line', 'after'));
    fireEvent.click(screen.getByRole('button', { name: /save merge/i }));

    await waitFor(() => expect(onSave).toHaveBeenCalledWith(version('theirs line'), 'v1'));
  });

  it('sees only the real conflict when one side also changed the line endings, and keeps its choice', async () => {
    const base = file('= Title', 'base line', 'after');
    mockGetConflictStages.mockResolvedValue({
      base,
      ours: base.replace('base', 'ours'),
      theirs: base.replace('base', 'theirs').replaceAll('\n', '\r\n'),
      isBinary: false,
      version: 'v1',
    });
    const { onSave } = renderEditor();
    await loaded();

    expect(screen.getByText('1 conflict remaining')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Use ours' }));
    fireEvent.click(screen.getByRole('button', { name: /save merge/i }));

    await waitFor(() => expect(onSave).toHaveBeenCalledWith('= Title\r\nours line\r\nafter\r\n', 'v1'));
  });

  it('warns before saving with unresolved conflicts, and saves only once confirmed', async () => {
    mockGetConflictStages.mockResolvedValue(STAGES);
    const { onSave } = renderEditor();
    await loaded();
    expect(screen.getByText(/saving with unresolved conflicts asks for confirmation/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /save merge/i }));

    expect(onSave).not.toHaveBeenCalled();
    expect(screen.getByRole('alert')).toHaveTextContent(/1 conflict is still unresolved/i);

    fireEvent.click(screen.getByRole('button', { name: /keep resolving/i }));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /save merge/i }));
    fireEvent.click(screen.getByRole('button', { name: /save anyway/i }));
    await waitFor(() => expect(onSave).toHaveBeenCalledWith(pane(/result/i).state.doc.toString(), 'v1'));
  });

  it('keeps the Save button disabled while the resolve promise is pending, re-enabling once it settles', async () => {
    mockGetConflictStages.mockResolvedValue(STAGES);
    let settleResolve: (() => void) | undefined;
    const onSave = jest.fn(
      () =>
        new Promise<void>((resolveSave) => {
          settleResolve = resolveSave;
        }),
    );
    renderEditor({ onSave });
    await loaded();
    fireEvent.click(within(screen.getByRole('toolbar')).getByRole('button', { name: /^use ours$/i }));
    const saveButton = screen.getByRole('button', { name: /save merge/i });
    expect(saveButton).toBeEnabled();

    fireEvent.click(saveButton);

    // While the resolve promise is still in flight the button must stay disabled, so a second click
    // cannot start a duplicate concurrent resolve.
    await waitFor(() => expect(screen.getByRole('button', { name: /saving/i })).toBeDisabled());
    expect(onSave).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: /saving/i }));
    expect(onSave).toHaveBeenCalledTimes(1);

    settleResolve?.();
    await waitFor(() => expect(screen.getByRole('button', { name: /save merge/i })).toBeEnabled());
  });

  it('re-enables the Save button after a rejected resolve so the author can retry', async () => {
    mockGetConflictStages.mockResolvedValue(STAGES);
    let rejectResolve: ((reason: unknown) => void) | undefined;
    const onSave = jest.fn(
      () =>
        new Promise<void>((_resolveSave, reject) => {
          rejectResolve = reject;
        }),
    );
    renderEditor({ onSave });
    await loaded();
    fireEvent.click(within(screen.getByRole('toolbar')).getByRole('button', { name: /^use ours$/i }));
    fireEvent.click(screen.getByRole('button', { name: /save merge/i }));

    await waitFor(() => expect(screen.getByRole('button', { name: /saving/i })).toBeDisabled());

    rejectResolve?.(new Error('resolve failed'));
    await waitFor(() => expect(screen.getByRole('button', { name: /save merge/i })).toBeEnabled());
  });

  it('calls onCancel without saving', async () => {
    mockGetConflictStages.mockResolvedValue(STAGES);
    const { onSave, onCancel } = renderEditor();
    await loaded();

    fireEvent.click(screen.getByRole('button', { name: /^cancel$/i }));

    expect(onCancel).toHaveBeenCalled();
    expect(onSave).not.toHaveBeenCalled();
  });
});
