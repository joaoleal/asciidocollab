import type { ComponentProps } from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { EditorView } from '@codemirror/view';
import { language } from '@codemirror/language';
import { ConflictMergeEditor } from '@/components/git/conflict-merge-editor';
import { getConflictStages } from '@/lib/api/git';
import type { ConflictStagesDto } from '@asciidocollab/shared';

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
      oursLabel={overrides.oursLabel}
      theirsLabel={overrides.theirsLabel}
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
    mockGetConflictStages.mockResolvedValue({ base: null, ours: '', theirs: '', isBinary: true });
    renderEditor({ path: 'logo.png' });

    await waitFor(() => expect(screen.getByText(/binary file/i)).toBeInTheDocument());
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
  });

  it('shows modify/delete guidance with no editor when "ours" deleted the file', async () => {
    mockGetConflictStages.mockResolvedValue({ base: 'base text', ours: null, theirs: 'theirs text', isBinary: false });
    renderEditor({ path: 'gone.adoc' });

    await waitFor(() => expect(screen.getByText(/modified on one side and deleted on the other/i)).toBeInTheDocument());
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
  });

  it('shows modify/delete guidance with no editor when "theirs" deleted the file', async () => {
    mockGetConflictStages.mockResolvedValue({ base: 'base text', ours: 'ours text', theirs: null, isBinary: false });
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
    renderEditor({ oursLabel: 'Yours — main', theirsLabel: 'Incoming — main on the remote' });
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
    [/^accept left$/i, 'ours line\n'],
    [/^accept right$/i, 'theirs line\n'],
    [/^left then right$/i, 'ours line\ntheirs line\n'],
    [/^right then left$/i, 'theirs line\nours line\n'],
  ])('applies %s from the toolbar to the active conflict', async (name, expected) => {
    mockGetConflictStages.mockResolvedValue(STAGES);
    renderEditor();
    await loaded();

    fireEvent.click(within(screen.getByRole('toolbar')).getByRole('button', { name }));

    expect(pane(/result/i).state.doc.toString()).toBe(`= Title\n${expected}middle\ntheirs appended\n`);
    expect(screen.getByText('All conflicts resolved')).toBeInTheDocument();
  });

  it('ignores a conflict, keeping the result text and counting it resolved', async () => {
    mockGetConflictStages.mockResolvedValue(STAGES);
    renderEditor();
    await loaded();

    fireEvent.click(within(screen.getByRole('toolbar')).getByRole('button', { name: /^ignore$/i }));

    expect(pane(/result/i).state.doc.toString()).toContain('base line');
    expect(screen.getByText('All conflicts resolved')).toBeInTheDocument();
  });

  it('navigates between unresolved conflicts', async () => {
    mockGetConflictStages.mockResolvedValue({
      base: file('a', 'b', 'c', 'd', 'e'),
      ours: file('A1', 'b', 'c', 'd', 'E1'),
      theirs: file('A2', 'b', 'c', 'd', 'E2'),
      isBinary: false,
    });
    renderEditor();
    await loaded();
    expect(screen.getByText('2 conflicts remaining')).toBeInTheDocument();
    expect(screen.getByText('Conflict 1 of 2')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /next conflict/i }));
    expect(screen.getByText('Conflict 2 of 2')).toBeInTheDocument();

    fireEvent.click(within(screen.getByRole('toolbar')).getByRole('button', { name: /^accept right$/i }));
    expect(pane(/result/i).state.doc.toString()).toBe(file('a', 'b', 'c', 'd', 'E2'));
    expect(screen.getByText('1 conflict remaining')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /previous conflict/i }));
    expect(screen.getByText('Conflict 1 of 2')).toBeInTheDocument();
  });

  it('disables navigation and the conflict actions once nothing is left to resolve', async () => {
    mockGetConflictStages.mockResolvedValue({ base: file('a'), ours: file('a', 'b'), theirs: file('a'), isBinary: false });
    renderEditor();
    await loaded();

    expect(screen.getByText('No conflicts — the changes merged cleanly')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /next conflict/i })).toBeDisabled();
    expect(within(screen.getByRole('toolbar')).getByRole('button', { name: /^accept left$/i })).toBeDisabled();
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
    fireEvent.click(within(screen.getByRole('toolbar')).getByRole('button', { name: /^ignore$/i }));
    fireEvent.click(screen.getByRole('button', { name: /save merge/i }));

    await waitFor(() => expect(onSave).toHaveBeenCalledWith('the final merged text'));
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
    await waitFor(() => expect(onSave).toHaveBeenCalledWith(pane(/result/i).state.doc.toString()));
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
    fireEvent.click(within(screen.getByRole('toolbar')).getByRole('button', { name: /^accept left$/i }));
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
    fireEvent.click(within(screen.getByRole('toolbar')).getByRole('button', { name: /^accept left$/i }));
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
