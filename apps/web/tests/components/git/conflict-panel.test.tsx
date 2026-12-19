import React from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { EditorView } from '@codemirror/view';
import {
  ConflictPanel,
  conflictBadgeStyle,
  describeCompleteFailure,
  describeConflictFailure,
} from '@/components/git/conflict-panel';
import { ApiError } from '@/lib/api/transport';
import { conflictSideLabels, DEFAULT_CONFLICT_SIDE_LABELS } from '@/lib/git/conflict-side-labels';
import type { ConflictSummaryDto } from '@asciidocollab/shared';

const mockGetConflictStages = jest.fn();

jest.mock('@/lib/api/git', () => ({
  ...jest.requireActual('@/lib/api/git'),
  getConflictStages: (...parameters: unknown[]) => mockGetConflictStages(...parameters),
}));

const FILES: ConflictSummaryDto[] = [
  { path: 'a.adoc', isBinary: false, resolved: false },
  { path: 'logo.png', isBinary: true, resolved: true },
];

function renderPanel(overrides: Partial<React.ComponentProps<typeof ConflictPanel>> = {}) {
  const onOpenChange = overrides.onOpenChange ?? jest.fn();
  const resolve = overrides.resolve ?? jest.fn().mockResolvedValue(undefined);
  const complete = overrides.complete ?? jest.fn();
  const undo = overrides.undo ?? jest.fn();
  const element = (current: Partial<React.ComponentProps<typeof ConflictPanel>>) => (
    <ConflictPanel
      projectId="proj1"
      open={current.open ?? true}
      onOpenChange={onOpenChange}
      files={current.files ?? FILES}
      loading={current.loading ?? false}
      error={current.error ?? null}
      allResolved={current.allResolved ?? false}
      resolve={resolve}
      complete={complete}
      undo={undo}
      completing={current.completing ?? false}
      message={current.message ?? null}
      sideLabels={current.sideLabels}
    />
  );
  const view = render(element(overrides));
  return {
    onOpenChange,
    resolve,
    complete,
    undo,
    unmount: view.unmount,
    rerender: (next: Partial<React.ComponentProps<typeof ConflictPanel>>) => view.rerender(element({ ...overrides, ...next })),
  };
}

/** Takes one side for the open file, with one press. */
function takeWholeFile(region: HTMLElement, name: RegExp): void {
  fireEvent.click(within(region).getByRole('button', { name }));
}

beforeEach(() => {
  jest.clearAllMocks();
});

/** What the merge editor on screen holds. */
const resultText = () =>
  EditorView.findFromDOM(screen.getByRole('textbox', { name: /result/i }))?.state.doc.toString();
/** The open editors, hidden ones included: what the user can still come back to. */
const editors = () => screen.queryAllByRole('textbox', { name: /result/i, hidden: true });

/** Leaves the page, and says whether the browser would ask first. */
const leave = () => {
  const event = new Event('beforeunload', { cancelable: true });
  globalThis.dispatchEvent(event);
  return event.defaultPrevented;
};

describe('ConflictPanel loading/empty/error states', () => {
  it('shows a loading state', () => {
    renderPanel({ loading: true, files: [] });
    expect(screen.getByText(/loading conflicts/i)).toBeInTheDocument();
  });

  it('shows an HTTP-error state, not stuck on loading', () => {
    renderPanel({ loading: false, error: 'Failed to load conflicts.', files: [] });
    expect(screen.queryByText(/loading conflicts/i)).not.toBeInTheDocument();
    expect(screen.getByText('Failed to load conflicts.')).toBeInTheDocument();
  });

  it('shows an empty state once loaded with nothing to resolve', () => {
    renderPanel({ loading: false, files: [] });
    expect(screen.getByText(/no conflicting files/i)).toBeInTheDocument();
  });

  it('shows the network-failure error state the same way as any other unexpected load failure', () => {
    renderPanel({ loading: false, error: 'Failed to load conflicts.', files: [] });
    expect(screen.getByRole('alert')).toHaveTextContent('Failed to load conflicts.');
  });
});

/** The shared file list the panel shows its conflicting files in. */
function fileList(): HTMLElement {
  return screen.getByRole('tree', { name: 'Conflicting files' });
}

/** The list row of a file, by its full path. A row adds the folder only where two files share a name. */
function row(path: string): HTMLElement {
  const name = path.slice(path.lastIndexOf('/') + 1);
  const directory = path.slice(0, Math.max(0, path.lastIndexOf('/')));
  const named = within(fileList())
    .getAllByRole('treeitem')
    .filter((candidate) => candidate.textContent?.startsWith(name));
  const found = named.length > 1 ? named.find((candidate) => candidate.textContent?.includes(directory)) : named[0];
  if (!found) throw new Error(`no row for ${path}`);
  return found;
}

/** The selected file's details: its heading is the file's path. */
function details(path: string): HTMLElement {
  return screen.getByRole('region', { name: path });
}

/** Opens a file from the list, as a click on its row does. */
function openFile(path: string): void {
  fireEvent.click(row(path));
}

/** The drawing on the named button. */
function iconOf(name: string): string | undefined {
  return screen.getByRole('button', { name }).querySelector('svg')?.innerHTML;
}

const PULL_LABELS = conflictSideLabels('PULL', 'main');
const SWITCH_LABELS = conflictSideLabels('BRANCH_SWITCH', 'feature');

describe('ConflictPanel file list', () => {
  beforeEach(() => localStorage.clear());

  it('lists every conflicting file in the shared file list, badged conflicted or resolved', () => {
    renderPanel();
    expect(within(fileList()).getByText('a.adoc')).toBeInTheDocument();
    expect(within(fileList()).getByText('logo.png')).toBeInTheDocument();
    expect(within(fileList()).getByText('Conflicted')).toBeInTheDocument();
    expect(within(fileList()).getByText('Resolved')).toBeInTheDocument();
  });

  it('shows how many files are resolved, with a progress bar', () => {
    renderPanel();
    expect(screen.getByText('1 of 2 files resolved')).toBeInTheDocument();
    const bar = screen.getByRole('progressbar', { name: 'Files resolved' });
    expect(bar).toHaveAttribute('aria-valuenow', '1');
    expect(bar).toHaveAttribute('aria-valuemax', '2');
  });

  it('counts a single file in the singular, resolved or not', () => {
    const view = renderPanel({ files: [{ path: 'a.adoc', isBinary: false, resolved: false }] });
    expect(screen.getByText('0 of 1 file resolved')).toBeInTheDocument();
    view.rerender({ files: [{ path: 'a.adoc', isBinary: false, resolved: true }] });
    expect(screen.getByText('1 of 1 file resolved')).toBeInTheDocument();
  });

  it('starts on the first unresolved file, marked current in the list', () => {
    renderPanel({
      files: [
        { path: 'done.adoc', isBinary: false, resolved: true },
        { path: 'todo.adoc', isBinary: false, resolved: false },
      ],
    });
    expect(details('todo.adoc')).toBeInTheDocument();
    expect(row('todo.adoc')).toHaveAttribute('aria-current', 'true');
  });

  it('shows the file opened from the list', () => {
    renderPanel();
    openFile('logo.png');
    expect(details('logo.png')).toBeInTheDocument();
    expect(row('logo.png')).toHaveAttribute('aria-current', 'true');
  });

  it('offers no merge editor for a binary file, saying why', () => {
    renderPanel();
    openFile('logo.png');
    expect(within(details('logo.png')).queryByRole('button', { name: /open merge editor/i })).not.toBeInTheDocument();
    expect(within(details('logo.png')).getByText(/binary file/i)).toBeInTheDocument();
  });

  it('offers the merge editor for a text file', () => {
    renderPanel();
    expect(within(details('a.adoc')).getByRole('button', { name: /open merge editor/i })).toBeInTheDocument();
  });

  it.each([
    [/^all ours$/i, 'ours'],
    [/^all theirs$/i, 'theirs'],
  ] as const)('%s calls resolve with that side', (name, resolution) => {
    const { resolve } = renderPanel();
    takeWholeFile(details('a.adoc'), name);
    expect(resolve).toHaveBeenCalledWith('a.adoc', resolution, undefined);
  });

  it('offers both whole-file choices as buttons, one press each, named after the panes', async () => {
    renderPanel({ sideLabels: PULL_LABELS });
    const region = within(details('a.adoc'));
    const yours = region.getByRole('button', { name: 'All yours' });
    const incoming = region.getByRole('button', { name: 'All incoming' });
    expect(yours).not.toHaveAttribute('aria-haspopup');
    expect(incoming).not.toHaveAttribute('aria-haspopup');
    expect(region.getByRole('button', { name: /open merge editor/i })).toBeInTheDocument();

    fireEvent.keyDown(yours, { key: 'Tab' });
    fireEvent.focus(yours);
    expect(await screen.findByRole('tooltip')).toHaveTextContent(/Yours — main.*press 1/);
  });

  it.each([
    ['pull', PULL_LABELS, ['All yours', 'All incoming'], ['Use yours', 'Use incoming']],
    ['branch switch', SWITCH_LABELS, ['All from the branch', 'All your changes'], ['Use branch', 'Use your changes']],
  ])('never offers a whole-file choice that looks like one for a single conflict (%s)', async (_name, sideLabels, whole, single) => {
    mockGetConflictStages.mockResolvedValue({ base: 'base\n', ours: 'ours\n', theirs: 'theirs\n', isBinary: false });
    renderPanel({ sideLabels });
    fireEvent.click(screen.getByRole('button', { name: 'Open merge editor' }));
    const conflictRow = await screen.findByRole('toolbar', { name: 'Conflict resolution' });
    const wholeRow = screen.getByRole('group', { name: 'Whole file' });
    expect(conflictRow).toHaveTextContent(/^Conflict 1 of 1/);

    const wholeFile = within(wholeRow).getAllByRole('button');
    const buttons = [...wholeFile, ...within(conflictRow).getAllByRole('button')];
    const names = buttons.map((button) => button.getAttribute('aria-label') ?? button.textContent);
    expect(wholeFile.map((button) => button.textContent)).toEqual(whole);
    expect(names).toEqual(expect.arrayContaining(single));
    expect(new Set(names).size).toBe(names.length);
    const shapes = buttons.map((button) => button.querySelector('svg')?.innerHTML);
    expect(shapes).not.toContain(undefined);
    expect(new Set(shapes).size).toBe(shapes.length);
  });

  it('draws the user\'s own side the same whichever pane an operation puts it in', () => {
    const view = renderPanel({ sideLabels: PULL_LABELS });
    const own = iconOf('All yours');
    view.rerender({ sideLabels: SWITCH_LABELS });
    expect(iconOf('All your changes')).toBe(own);
    expect(iconOf('All from the branch')).not.toBe(own);
  });

  it('gives each whole-file choice an icon of its own', () => {
    renderPanel();
    const shapes = within(details('a.adoc'))
      .getAllByRole('button')
      .map((button) => button.querySelector('svg')?.innerHTML);
    expect(shapes).not.toContain(undefined);
    expect(new Set(shapes).size).toBe(shapes.length);
  });

  it('shows the whole path of the open file, never cut off', () => {
    const path = `chapters/${'a-very-long-folder-name/'.repeat(6)}introduction.adoc`;
    renderPanel({ files: [{ path, isBinary: false, resolved: false }] });
    const heading = screen.getByRole('heading', { name: path });
    expect(heading).toHaveClass('break-all');
    expect(heading.className).not.toMatch(/truncate/);
  });

  it('moves on to the next unresolved file once one is resolved', async () => {
    const files: ConflictSummaryDto[] = [
      { path: 'one.adoc', isBinary: false, resolved: false },
      { path: 'two.adoc', isBinary: false, resolved: false },
    ];
    const resolve = jest.fn().mockResolvedValue(undefined);
    const view = renderPanel({ files, resolve });
    takeWholeFile(details('one.adoc'), /^all ours$/i);
    await waitFor(() => expect(resolve).toHaveBeenCalled());

    view.rerender({ files: [{ ...files[0], resolved: true }, files[1]] });

    await waitFor(() => expect(details('two.adoc')).toBeInTheDocument());
  });

  it('surfaces a refused resolve in the dialog\'s one error region, above its buttons, naming the file', async () => {
    const resolve = jest.fn().mockRejectedValue(new ApiError(403, 'insufficient_role', 'nope'));
    renderPanel({ resolve });
    takeWholeFile(details('a.adoc'), /^all ours$/i);

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('a.adoc: You need editor access to resolve conflicts.');
    expect(screen.getAllByRole('alert')).toHaveLength(1);
    // Directly above the dialog's own buttons.
    expect(alert.nextElementSibling).toContainElement(screen.getByRole('button', { name: /^complete$/i }));
  });

  it('opens the merge editor for a text file and saves through resolve', async () => {
    mockGetConflictStages.mockResolvedValue({ base: null, ours: 'ours text', theirs: 'theirs text', isBinary: false, version: 'v1' });
    const { resolve } = renderPanel();
    fireEvent.click(within(details('a.adoc')).getByRole('button', { name: /open merge editor/i }));

    const resultContent = await screen.findByRole('textbox', { name: /result/i });
    const result = EditorView.findFromDOM(resultContent);
    act(() => {
      result?.dispatch({ changes: { from: 0, to: result.state.doc.length, insert: 'final merged text' } });
    });
    fireEvent.click(within(screen.getByRole('toolbar')).getByRole('button', { name: /^mark resolved$/i }));
    fireEvent.click(screen.getByRole('button', { name: /save merge/i }));

    await waitFor(() => expect(resolve).toHaveBeenCalledWith('a.adoc', 'merged', {
      content: 'final merged text',
      stagesVersion: 'v1',
    }));
  });

  it('takes the whole window while a merge is being edited', async () => {
    mockGetConflictStages.mockResolvedValue({ base: 'base\n', ours: 'ours\n', theirs: 'theirs\n', isBinary: false });
    renderPanel();
    expect(screen.getByRole('dialog').className).toMatch(/max-w-5xl/);

    fireEvent.click(within(details('a.adoc')).getByRole('button', { name: /open merge editor/i }));
    await screen.findByRole('textbox', { name: /result/i });

    expect(screen.getByRole('dialog').className).toMatch(/h-\[calc\(100dvh-2rem\)\]/);
    expect(screen.getByRole('dialog').className).not.toMatch(/max-w-5xl/);

    fireEvent.click(screen.getByRole('button', { name: /^cancel$/i }));
    expect(screen.getByRole('dialog').className).toMatch(/max-w-5xl/);
  });

  it('names the merge panes and actions with the side labels it is given', async () => {
    mockGetConflictStages.mockResolvedValue({ base: 'base\n', ours: 'ours\n', theirs: 'theirs\n', isBinary: false });
    renderPanel({ sideLabels: PULL_LABELS });
    fireEvent.click(within(details('a.adoc')).getByRole('button', { name: /open merge editor/i }));

    expect(await screen.findByRole('heading', { name: /yours — main/i })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: /incoming — main on the remote/i })).toBeInTheDocument();
    expect(within(screen.getByRole('toolbar')).getByRole('button', { name: /^use incoming$/i })).toBeInTheDocument();
  });

  it('keeps the file list beside the merge editor, so another file is one click away', async () => {
    mockGetConflictStages.mockResolvedValue({ base: 'base\n', ours: 'ours\n', theirs: 'theirs\n', isBinary: false });
    renderPanel({
      files: [
        { path: 'one.adoc', isBinary: false, resolved: false },
        { path: 'two.adoc', isBinary: false, resolved: false },
      ],
    });
    fireEvent.click(within(details('one.adoc')).getByRole('button', { name: /open merge editor/i }));
    await screen.findByRole('textbox', { name: /result/i });

    openFile('two.adoc');

    await waitFor(() => expect(mockGetConflictStages).toHaveBeenLastCalledWith('proj1', 'two.adoc'));
    expect(details('two.adoc')).toBeInTheDocument();
    expect(await screen.findByRole('textbox', { name: /result/i })).toBeInTheDocument();
  });
});

describe('ConflictPanel taking a side from the keyboard', () => {
  beforeEach(() => localStorage.clear());

  const TWO: ConflictSummaryDto[] = [
    { path: 'one.adoc', isBinary: false, resolved: false },
    { path: 'two.adoc', isBinary: false, resolved: false },
  ];

  it.each([
    ['1', 'ours'],
    ['2', 'theirs'],
  ])('%s in the file list resolves the open file with %s', (key, resolution) => {
    const { resolve } = renderPanel({ files: TWO });
    fireEvent.focus(fileList());
    fireEvent.keyDown(fileList(), { key });
    expect(resolve).toHaveBeenCalledWith('one.adoc', resolution, undefined);
  });

  it("opens the list's current row first when another file is open, so the key never hits an unseen file", () => {
    const { resolve } = renderPanel({ files: TWO });
    fireEvent.focus(fileList());
    fireEvent.keyDown(fileList(), { key: 'ArrowDown' });

    fireEvent.keyDown(fileList(), { key: '1' });
    expect(resolve).not.toHaveBeenCalled();
    expect(details('two.adoc')).toBeInTheDocument();

    fireEvent.keyDown(fileList(), { key: '1' });
    expect(resolve).toHaveBeenCalledWith('two.adoc', 'ours', undefined);
  });

  it('ignores the keys with a modifier, and outside the list', () => {
    const { resolve } = renderPanel({ files: TWO });
    fireEvent.keyDown(fileList(), { key: '1', ctrlKey: true });
    fireEvent.keyDown(screen.getByRole('button', { name: 'Next unresolved file' }), { key: '1' });
    expect(resolve).not.toHaveBeenCalled();
  });
});

const question = () => screen.getByRole('group', { name: 'Before you lose work' });

/** Opens the merge editor of the open file and decides its conflict, leaving the merge unsaved. */
async function startMerge(path: string): Promise<void> {
  if (screen.queryByRole('region', { name: path }) === null) openFile(path);
  fireEvent.click(within(details(path)).getByRole('button', { name: /open merge editor/i }));
  await screen.findByRole('textbox', { name: /result/i });
  fireEvent.click(within(screen.getByRole('toolbar')).getByRole('button', { name: /^use ours$/i }));
}

describe('ConflictPanel never throws merge work away unasked', () => {
  beforeEach(() => {
    localStorage.clear();
    mockGetConflictStages.mockResolvedValue({ base: 'base\n', ours: 'ours\n', theirs: 'theirs\n', isBinary: false });
  });

  const ONE: ConflictSummaryDto[] = [{ path: 'one.adoc', isBinary: false, resolved: false }];

  it('asks before Cancel closes an unsaved merge', async () => {
    renderPanel({ files: ONE });
    await startMerge('one.adoc');

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(question()).toHaveTextContent('Discard your unsaved merge of one.adoc?');
    fireEvent.click(screen.getByRole('button', { name: 'Keep editing' }));
    expect(screen.getByRole('textbox', { name: /result/i })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    fireEvent.click(screen.getByRole('button', { name: 'Discard the merge' }));
    expect(screen.queryByRole('textbox', { name: /result/i })).not.toBeInTheDocument();
  });

  it('asks before one side for the whole file replaces an unsaved merge', async () => {
    const { resolve } = renderPanel({ files: ONE });
    await startMerge('one.adoc');

    takeWholeFile(details('one.adoc'), /^all theirs$/i);
    expect(resolve).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Discard and use theirs' }));
    expect(resolve).toHaveBeenCalledWith('one.adoc', 'theirs', undefined);
  });

  describe('with a merge half done in one of several files', () => {
    const THREE: ConflictSummaryDto[] = [
      { path: 'one.adoc', isBinary: false, resolved: false },
      { path: 'two.adoc', isBinary: false, resolved: false },
      { path: 'logo.png', isBinary: true, resolved: false },
    ];

    it('keeps it when another file is opened, without asking, and shows it again on the way back', async () => {
      renderPanel({ files: THREE });
      await startMerge('one.adoc');
      const [editor] = editors();

      openFile('two.adoc');
      expect(details('two.adoc')).toBeInTheDocument();
      expect(screen.queryByRole('group', { name: 'Before you lose work' })).not.toBeInTheDocument();
      await waitFor(() => expect(editors()).toHaveLength(2));

      openFile('one.adoc');
      expect(resultText()).toBe('ours\n');
      // The same editor, not a new one with the same text: its undo history and place are kept as well.
      expect(editors()).toEqual([editor]);
    });

    it('comes back to it in the merge editor from a file that has none', async () => {
      renderPanel({ files: THREE });
      await startMerge('one.adoc');
      openFile('logo.png');
      expect(within(details('logo.png')).getByText(/binary file/i)).toBeInTheDocument();

      openFile('one.adoc');
      expect(resultText()).toBe('ours\n');
    });

    it('says in the list which files hold an unsaved merge', async () => {
      renderPanel({ files: THREE });
      await startMerge('one.adoc');
      openFile('two.adoc');
      expect(within(fileList()).getByRole('treeitem', { name: /one\.adoc/ })).toHaveTextContent('unsaved merge');
      expect(within(fileList()).getByRole('treeitem', { name: /two\.adoc/ })).not.toHaveTextContent('unsaved merge');
    });

    it('keeps it while another file is resolved and when the list cannot be re-read', async () => {
      const { rerender } = renderPanel({ files: THREE });
      await startMerge('one.adoc');
      openFile('two.adoc');
      takeWholeFile(details('two.adoc'), /^all theirs$/i);
      await act(async () => {
        rerender({ files: THREE.map((file) => ({ ...file, resolved: file.path === 'two.adoc' })), error: 'out of date' });
      });

      openFile('one.adoc');
      expect(resultText()).toBe('ours\n');
      expect(screen.getByRole('alert')).toHaveTextContent('out of date');
    });

    it('holds Complete and Decide later, naming the file, even while another one is open', async () => {
      const { complete, onOpenChange } = renderPanel({ files: THREE.map((file) => ({ ...file, resolved: true })), allResolved: true });
      await startMerge('one.adoc');
      openFile('two.adoc');

      for (const name of ['Complete', 'Decide later']) {
        const button = screen.getByRole('button', { name });
        expect(button).toBeDisabled();
        fireEvent.click(button);
      }
      expect(complete).not.toHaveBeenCalled();
      expect(onOpenChange).not.toHaveBeenCalled();
    });

    it('says which merges an undo would throw away', async () => {
      const { undo } = renderPanel({ files: THREE, sideLabels: PULL_LABELS });
      openFile('one.adoc');
      fireEvent.click(within(details('one.adoc')).getByRole('button', { name: /open merge editor/i }));
      await screen.findByRole('textbox', { name: /result/i });
      fireEvent.click(within(screen.getByRole('toolbar')).getByRole('button', { name: /^use yours$/i }));
      openFile('two.adoc');

      fireEvent.click(screen.getByRole('button', { name: 'Undo pull' }));
      expect(undo).not.toHaveBeenCalled();
      expect(question()).toHaveTextContent('This throws away your unsaved merge of one.adoc.');
    });

    it('has the browser ask before the page is left, and only then', async () => {
      const { unmount } = renderPanel({ files: THREE });
      expect(leave()).toBe(false);
      await startMerge('one.adoc');
      expect(leave()).toBe(true);
      unmount();
      expect(leave()).toBe(false);
    });
  });

  it('asks before replacing how a file was already resolved', () => {
    const { resolve } = renderPanel({ files: [{ ...ONE[0], resolved: true }], allResolved: true });
    takeWholeFile(details('one.adoc'), /^all ours$/i);
    expect(resolve).not.toHaveBeenCalled();
    expect(question()).toHaveTextContent('one.adoc is already resolved.');
    fireEvent.click(screen.getByRole('button', { name: 'Keep it as it is' }));
    expect(resolve).not.toHaveBeenCalled();
  });

  it('asks before an undo throws away files already resolved, saying how many', () => {
    const { undo } = renderPanel({ sideLabels: PULL_LABELS });
    fireEvent.click(screen.getByRole('button', { name: 'Undo pull' }));
    expect(undo).not.toHaveBeenCalled();
    expect(question()).toHaveTextContent(/Undo pull\? This throws away how you resolved 1 file\./);
    fireEvent.click(screen.getByRole('button', { name: 'Throw it away and undo' }));
    expect(undo).toHaveBeenCalledTimes(1);
  });
});

describe('ConflictPanel unresolved-file navigation', () => {
  beforeEach(() => localStorage.clear());

  const THREE: ConflictSummaryDto[] = [
    { path: 'a.adoc', isBinary: false, resolved: false },
    { path: 'b.adoc', isBinary: false, resolved: true },
    { path: 'c.adoc', isBinary: false, resolved: false },
  ];

  it('moves to the next and previous unresolved file, skipping resolved ones and wrapping', () => {
    renderPanel({ files: THREE });
    expect(details('a.adoc')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Next unresolved file' }));
    expect(details('c.adoc')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Next unresolved file' }));
    expect(details('a.adoc')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Previous unresolved file' }));
    expect(details('c.adoc')).toBeInTheDocument();
  });

  // The API lists these in one order; the folder tree shows them folders-first, by name.
  const NESTED: ConflictSummaryDto[] = [
    { path: 'z.adoc', isBinary: false, resolved: false },
    { path: 'docs/b.adoc', isBinary: false, resolved: false },
    { path: 'a.adoc', isBinary: false, resolved: true },
    { path: 'docs/a.adoc', isBinary: false, resolved: false },
  ];

  it('follows the flat list\'s order in list view: by path, numbers by value, not the order the API sent', () => {
    renderPanel({
      files: [
        { path: 'page-10.adoc', isBinary: false, resolved: false },
        { path: 'docs/b.adoc', isBinary: false, resolved: false },
        { path: 'page-2.adoc', isBinary: false, resolved: false },
        { path: 'a.adoc', isBinary: false, resolved: false },
      ],
    });
    expect(details('a.adoc')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Next unresolved file' }));
    expect(details('docs/b.adoc')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Next unresolved file' }));
    expect(details('page-2.adoc')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Next unresolved file' }));
    expect(details('page-10.adoc')).toBeInTheDocument();
  });

  it('follows the folder tree\'s order in tree view', () => {
    // The flat list shows a.adoc first; the tree shows the docs folder before it.
    renderPanel({ files: NESTED.map((file) => (file.path === 'a.adoc' ? { ...file, resolved: false } : file)) });
    fireEvent.click(screen.getByRole('button', { name: 'Folder tree' }));

    // a.adoc, first in the flat list, stays open; from there the tree goes on to z.adoc, then wraps.
    expect(details('a.adoc')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Next unresolved file' }));
    expect(details('z.adoc')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Next unresolved file' }));
    expect(details('docs/a.adoc')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Next unresolved file' }));
    expect(details('docs/b.adoc')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Previous unresolved file' }));
    expect(details('docs/a.adoc')).toBeInTheDocument();
  });

  it('opens on the first unresolved file the folder tree shows', () => {
    localStorage.setItem('asciidocollab.conflicts.filesView', 'tree');
    renderPanel({ files: NESTED });
    expect(details('docs/a.adoc')).toBeInTheDocument();
  });

  it('moves on to the next unresolved file in tree order once the current one is resolved', async () => {
    localStorage.setItem('asciidocollab.conflicts.filesView', 'tree');
    const resolve = jest.fn().mockResolvedValue(undefined);
    const { rerender } = renderPanel({ files: NESTED, resolve });
    takeWholeFile(details('docs/a.adoc'), /^all theirs$/i);
    await waitFor(() => expect(resolve).toHaveBeenCalledWith('docs/a.adoc', 'theirs', undefined));
    rerender({
      files: NESTED.map((file) => (file.path === 'docs/a.adoc' ? { ...file, resolved: true } : file)),
    });
    expect(details('docs/b.adoc')).toBeInTheDocument();
  });

  it('disables the navigation once every file is resolved', () => {
    renderPanel({ files: THREE.map((file) => ({ ...file, resolved: true })), allResolved: true });
    expect(screen.getByRole('button', { name: 'Next unresolved file' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Previous unresolved file' })).toBeDisabled();
    expect(screen.getByText('All 3 files resolved')).toBeInTheDocument();
  });

  it('scales to hundreds of conflicting files: only a window of rows is mounted and progress counts them all', () => {
    const files: ConflictSummaryDto[] = Array.from({ length: 600 }, (_, index) => ({
      path: `chapters/part-${String(index).padStart(3, '0')}.adoc`,
      isBinary: false,
      resolved: index % 3 === 0,
    }));
    renderPanel({ files });

    expect(within(fileList()).getAllByRole('treeitem').length).toBeLessThan(40);
    expect(screen.getByText('200 of 600 files resolved')).toBeInTheDocument();
    expect(details('chapters/part-001.adoc')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Previous unresolved file' }));
    expect(details('chapters/part-599.adoc')).toBeInTheDocument();
    // The far end of the list is scrolled into view and marked current.
    expect(row('chapters/part-599.adoc')).toHaveAttribute('aria-current', 'true');
  });

  it('switches between a flat list and a folder tree, and remembers the choice', () => {
    const files: ConflictSummaryDto[] = [
      { path: 'docs/a.adoc', isBinary: false, resolved: false },
      { path: 'docs/b.adoc', isBinary: false, resolved: false },
    ];
    const first = renderPanel({ files });
    fireEvent.click(screen.getByRole('button', { name: 'Folder tree' }));
    expect(within(fileList()).getByRole('button', { name: 'Collapse docs' })).toBeInTheDocument();
    first.unmount();

    renderPanel({ files });
    expect(within(fileList()).getByRole('button', { name: 'Collapse docs' })).toBeInTheDocument();
  });
});

describe('ConflictPanel Complete gate', () => {
  it('disables Complete while any file is unresolved', () => {
    renderPanel({ allResolved: false });
    expect(screen.getByRole('button', { name: /^complete$/i })).toBeDisabled();
  });

  it('enables Complete once every file is resolved', () => {
    renderPanel({ allResolved: true });
    expect(screen.getByRole('button', { name: /^complete$/i })).toBeEnabled();
  });

  it('makes the open merge be saved or cancelled before completing, so that it is never dropped unsaid', async () => {
    mockGetConflictStages.mockResolvedValue({ base: null, ours: 'ours text', theirs: 'theirs text', isBinary: false, version: 'v1' });
    renderPanel({ allResolved: true, files: [{ path: 'a.adoc', isBinary: false, resolved: true }] });
    fireEvent.click(within(details('a.adoc')).getByRole('button', { name: /open merge editor/i }));
    const result = EditorView.findFromDOM(await screen.findByRole('textbox', { name: /result/i }));

    act(() => {
      result?.dispatch({ changes: { from: 0, to: result.state.doc.length, insert: 'not saved yet' } });
    });

    expect(screen.getByRole('button', { name: /^complete$/i })).toBeDisabled();
  });

  it('closes an open merge editor when completing, since it may no longer show the present versions', async () => {
    mockGetConflictStages.mockResolvedValue({ base: null, ours: 'ours text', theirs: 'theirs text', isBinary: false, version: 'v1' });
    const { complete } = renderPanel({ allResolved: true, files: [{ path: 'a.adoc', isBinary: false, resolved: true }] });
    fireEvent.click(within(details('a.adoc')).getByRole('button', { name: /open merge editor/i }));
    await screen.findByRole('textbox', { name: /result/i });

    fireEvent.click(screen.getByRole('button', { name: /^complete$/i }));

    expect(complete).toHaveBeenCalled();
    expect(screen.queryByRole('textbox', { name: /result/i })).not.toBeInTheDocument();
  });

  it('disables Complete while completing even if all files are resolved', () => {
    renderPanel({ allResolved: true, completing: true });
    for (const button of screen.getAllByRole('button', { name: /working/i })) {
      expect(button).toBeDisabled();
    }
  });

  it('calls complete when Complete is clicked', () => {
    const { complete } = renderPanel({ allResolved: true, sideLabels: PULL_LABELS });
    fireEvent.click(screen.getByRole('button', { name: 'Complete pull' }));
    expect(complete).toHaveBeenCalled();
  });
});

describe('ConflictPanel undo', () => {
  it('undoes at once while nothing has been resolved yet, so nothing can be lost', () => {
    const { undo } = renderPanel({ sideLabels: PULL_LABELS, files: [FILES[0]] });
    fireEvent.click(screen.getByRole('button', { name: 'Undo pull' }));
    expect(undo).toHaveBeenCalled();
  });

  it('words a paused branch switch as a switch: its buttons and its instructions never mention a pull', () => {
    const { undo, complete } = renderPanel({ allResolved: true, files: [FILES[0]], sideLabels: SWITCH_LABELS });
    const dialog = screen.getByRole('dialog');
    expect(dialog).not.toHaveTextContent(/pull/i);
    expect(dialog).toHaveTextContent(SWITCH_LABELS.instructions);
    fireEvent.click(screen.getByRole('button', { name: 'Undo switch' }));
    fireEvent.click(screen.getByRole('button', { name: 'Complete switch' }));
    expect(undo).toHaveBeenCalled();
    expect(complete).toHaveBeenCalled();
  });

  it('says "Working…" on the undo button of a paused branch switch while it settles', () => {
    renderPanel({ completing: true, sideLabels: SWITCH_LABELS });
    expect(screen.queryByRole('button', { name: 'Undo switch' })).not.toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: 'Working…' }).length).toBeGreaterThan(0);
  });

  it('shows a refused complete/undo in the error region', () => {
    renderPanel({ message: { tone: 'error', text: 'There is no paused pull to undo.' } });
    expect(screen.getByRole('alert')).toHaveTextContent('There is no paused pull to undo.');
  });

  it('shows an informational outcome as status, not as an error', () => {
    renderPanel({ message: { tone: 'neutral', text: 'Paused again — conflicts need resolving.' } });
    expect(screen.getByRole('status')).toHaveTextContent('Paused again — conflicts need resolving.');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });
});

describe('ConflictPanel accessibility', () => {
  it('renders a real Dialog.Description', () => {
    renderPanel();
    const dialog = screen.getByRole('dialog');
    const describedById = dialog.getAttribute('aria-describedby');
    expect(describedById).toBeTruthy();
    expect(document.querySelector(`#${describedById}`)).toHaveTextContent(/resolve each conflicting file/i);
  });

  it('stays open on Escape', () => {
    const { onOpenChange } = renderPanel();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onOpenChange).not.toHaveBeenCalled();
  });

  it('closes on "Decide later", without resolving, completing or undoing anything', () => {
    const { onOpenChange, complete, undo, resolve } = renderPanel();
    fireEvent.click(screen.getByRole('button', { name: 'Decide later' }));
    expect(onOpenChange).toHaveBeenCalledWith(false);
    for (const action of [complete, undo, resolve]) expect(action).not.toHaveBeenCalled();
  });

  it('does not offer to leave while it is completing', () => {
    renderPanel({ completing: true });
    expect(screen.getByRole('button', { name: 'Decide later' })).toHaveAttribute('aria-disabled', 'true');
  });

  it('cannot be dismissed by an outside click', () => {
    const { onOpenChange } = renderPanel();
    fireEvent.pointerDown(document.body);
    expect(onOpenChange).not.toHaveBeenCalled();
  });
});

describe('conflictBadgeStyle', () => {
  it('maps resolved/unresolved to distinct tokenized styles', () => {
    expect(conflictBadgeStyle(true).label).toBe('Resolved');
    expect(conflictBadgeStyle(false).label).toBe('Unresolved');
  });
});

describe('describeCompleteFailure', () => {
  test.each([
    ['insufficient_role', 'You need editor access to do this.'],
    ['git_worker_unavailable', 'The git service is unavailable. Try again shortly.'],
    ['repository_not_connected', 'This project has no connected repository.'],
    ['unresolved_conflicts', 'Every conflicting file must be resolved first.'],
    ['nothing_to_undo', 'There is no paused pull to undo.'],
    [
      'conflicts_reopened',
      'Files changed while the conflict was open, so the pull was not completed and nothing was lost. Check the files marked unresolved again: they show the current text.',
    ],
    ['changes_not_settled', 'Recent edits are still being saved. Try again in a moment.'],
    ['landing_unfinished', 'Git is done, but not every file here shows it yet. The rest follows by itself in a moment; until then the project is locked.'],
    ['some_unmapped_code', "Couldn't complete the pull."],
  ])('maps %s to %s', (code, expectedMessage) => {
    expect(describeCompleteFailure(new ApiError(409, code, 'server said so'), PULL_LABELS)).toBe(expectedMessage);
  });

  it('falls back to the generic message for a non-ApiError', () => {
    expect(describeCompleteFailure(new Error('boom'), PULL_LABELS)).toBe("Couldn't complete the pull.");
  });

  it('names the paused operation it was given', () => {
    expect(describeCompleteFailure(new Error('boom'), SWITCH_LABELS)).toBe("Couldn't complete the branch switch.");
    expect(describeCompleteFailure(new ApiError(409, 'nothing_to_undo', 'none'), SWITCH_LABELS)).toBe(
      'There is no paused branch switch to undo.',
    );
    expect(describeCompleteFailure(new Error('boom'))).toBe("Couldn't complete the operation.");
    expect(describeCompleteFailure(new Error('boom'), DEFAULT_CONFLICT_SIDE_LABELS)).toBe(
      "Couldn't complete the operation.",
    );
  });
});

describe('describeConflictFailure', () => {
  test.each([
    ['insufficient_role', 'You need editor access to resolve conflicts.'],
    ['git_worker_unavailable', 'The git service is unavailable. Try again shortly.'],
    ['repository_not_connected', 'This project has no connected repository.'],
    [
      'conflicts_reopened',
      'This file changed after you opened it, so the merge was not saved. Copy what you need from it, then close and reopen the merge editor to see the current text.',
    ],
    ['validation_error', 'Enter the merged content before saving.'],
    ['some_unmapped_code', "Couldn't resolve this file."],
  ])('maps %s to %s', (code, expectedMessage) => {
    expect(describeConflictFailure(new ApiError(422, code, 'server said so'))).toBe(expectedMessage);
  });

  it('falls back to the generic message for a non-ApiError', () => {
    expect(describeConflictFailure(new Error('boom'))).toBe("Couldn't resolve this file.");
  });
});
