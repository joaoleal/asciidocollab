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

/** Opens a file's "Whole file" menu (keyboard, as Radix menus open in jsdom) and picks one side. */
function pickWholeFileSide(region: HTMLElement, name: RegExp): void {
  const trigger = within(region).getByRole('button', { name: /^whole file$/i });
  fireEvent.keyDown(trigger, { key: 'Enter' });
  fireEvent.click(screen.getByRole('menuitem', { name }));
}

beforeEach(() => {
  jest.clearAllMocks();
});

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

/** The selected file's details: its heading is the file's path. */
function details(path: string): HTMLElement {
  return screen.getByRole('region', { name: path });
}

/** Opens a file from the list, as a click on its row does. */
function openFile(path: string): void {
  fireEvent.click(within(fileList()).getByTitle(path));
}

const PULL_LABELS = conflictSideLabels('PULL', 'main');
const SWITCH_LABELS = conflictSideLabels('BRANCH_SWITCH', 'feature');

describe('ConflictPanel file list', () => {
  beforeEach(() => localStorage.clear());

  it('lists every conflicting file in the shared file list, badged conflicted or resolved', () => {
    renderPanel();
    expect(within(fileList()).getByText('a.adoc')).toBeInTheDocument();
    expect(within(fileList()).getByText('logo.png')).toBeInTheDocument();
    expect(within(fileList()).getByTitle('Conflicted')).toBeInTheDocument();
    expect(within(fileList()).getByTitle('Resolved')).toBeInTheDocument();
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
    expect(within(fileList()).getByTitle('todo.adoc')).toHaveAttribute('aria-current', 'true');
  });

  it('shows the file opened from the list', () => {
    renderPanel();
    openFile('logo.png');
    expect(details('logo.png')).toBeInTheDocument();
    expect(within(fileList()).getByTitle('logo.png')).toHaveAttribute('aria-current', 'true');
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
    [/^use ours for the whole file$/i, 'ours'],
    [/^use theirs for the whole file$/i, 'theirs'],
  ] as const)('%s calls resolve with that side', (name, resolution) => {
    const { resolve } = renderPanel();
    pickWholeFileSide(details('a.adoc'), name);
    expect(resolve).toHaveBeenCalledWith('a.adoc', resolution, undefined);
  });

  it('keeps both whole-file choices behind one compact "Whole file" menu, so the header fits one row', () => {
    renderPanel();
    const header = within(details('a.adoc'));
    expect(header.getByRole('button', { name: /^whole file$/i })).toHaveAttribute('aria-haspopup', 'menu');
    expect(header.queryByRole('button', { name: /for the whole file$/i })).not.toBeInTheDocument();
    // The menu sits beside, and apart from, the merge editor's own entry point.
    expect(header.getByRole('button', { name: /open merge editor/i })).toBeInTheDocument();
  });

  it('names the whole-file choices after the panes, with an icon on each', () => {
    renderPanel({ sideLabels: PULL_LABELS });
    for (const button of within(details('a.adoc')).getAllByRole('button')) expect(button.querySelector('svg')).not.toBeNull();
    fireEvent.keyDown(within(details('a.adoc')).getByRole('button', { name: /^whole file$/i }), { key: 'Enter' });
    const yours = screen.getByRole('menuitem', { name: /^use yours for the whole file$/i });
    const incoming = screen.getByRole('menuitem', { name: /^use incoming for the whole file$/i });
    expect(yours).toHaveAttribute('title', expect.stringContaining('Yours — main'));
    expect(incoming).toHaveAttribute('title', expect.stringContaining('Incoming — main on the remote'));
    expect(yours.querySelector('svg')).not.toBeNull();
    expect(incoming.querySelector('svg')).not.toBeNull();
  });

  it('moves on to the next unresolved file once one is resolved', async () => {
    const files: ConflictSummaryDto[] = [
      { path: 'one.adoc', isBinary: false, resolved: false },
      { path: 'two.adoc', isBinary: false, resolved: false },
    ];
    const resolve = jest.fn().mockResolvedValue(undefined);
    const view = renderPanel({ files, resolve });
    pickWholeFileSide(details('one.adoc'), /^use ours for the whole file$/i);
    await waitFor(() => expect(resolve).toHaveBeenCalled());

    view.rerender({ files: [{ ...files[0], resolved: true }, files[1]] });

    await waitFor(() => expect(details('two.adoc')).toBeInTheDocument());
  });

  it('surfaces a refused resolve in the dialog\'s one error region, above its buttons, naming the file', async () => {
    const resolve = jest.fn().mockRejectedValue(new ApiError(403, 'insufficient_role', 'nope'));
    renderPanel({ resolve });
    pickWholeFileSide(details('a.adoc'), /^use ours for the whole file$/i);

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('a.adoc: You need editor access to resolve conflicts.');
    expect(screen.getAllByRole('alert')).toHaveLength(1);
    // Directly above the dialog's own buttons.
    expect(alert.nextElementSibling).toContainElement(screen.getByRole('button', { name: /^complete$/i }));
  });

  it('opens the merge editor for a text file and saves through resolve', async () => {
    mockGetConflictStages.mockResolvedValue({ base: null, ours: 'ours text', theirs: 'theirs text', isBinary: false });
    const { resolve } = renderPanel();
    fireEvent.click(within(details('a.adoc')).getByRole('button', { name: /open merge editor/i }));

    const resultContent = await screen.findByRole('textbox', { name: /result/i });
    const result = EditorView.findFromDOM(resultContent);
    act(() => {
      result?.dispatch({ changes: { from: 0, to: result.state.doc.length, insert: 'final merged text' } });
    });
    fireEvent.click(within(screen.getByRole('toolbar')).getByRole('button', { name: /^mark resolved$/i }));
    fireEvent.click(screen.getByRole('button', { name: /save merge/i }));

    await waitFor(() => expect(resolve).toHaveBeenCalledWith('a.adoc', 'merged', 'final merged text'));
  });

  it('widens to nearly the full viewport while a merge is being edited', async () => {
    mockGetConflictStages.mockResolvedValue({ base: 'base\n', ours: 'ours\n', theirs: 'theirs\n', isBinary: false });
    renderPanel();
    expect(screen.getByRole('dialog').className).toMatch(/max-w-4xl/);

    fireEvent.click(within(details('a.adoc')).getByRole('button', { name: /open merge editor/i }));
    await screen.findByRole('textbox', { name: /result/i });

    expect(screen.getByRole('dialog').className).toMatch(/w-\[96vw\]/);
    expect(screen.getByRole('dialog').className).not.toMatch(/max-w-4xl/);

    fireEvent.click(screen.getByRole('button', { name: /^cancel$/i }));
    expect(screen.getByRole('dialog').className).toMatch(/max-w-4xl/);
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

  it('asks before switching files with an unsaved merge, and keeps the work on Keep editing', async () => {
    mockGetConflictStages.mockResolvedValue({ base: 'base\n', ours: 'ours\n', theirs: 'theirs\n', isBinary: false });
    renderPanel({
      files: [
        { path: 'one.adoc', isBinary: false, resolved: false },
        { path: 'two.adoc', isBinary: false, resolved: false },
      ],
    });
    fireEvent.click(within(details('one.adoc')).getByRole('button', { name: /open merge editor/i }));
    await screen.findByRole('textbox', { name: /result/i });
    fireEvent.click(within(screen.getByRole('toolbar')).getByRole('button', { name: /^use ours$/i }));

    openFile('two.adoc');

    expect(screen.getByText('Discard your unsaved merge of one.adoc?')).toBeInTheDocument();
    expect(details('one.adoc')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /keep editing/i }));
    expect(screen.queryByText(/discard your unsaved merge/i)).not.toBeInTheDocument();
    expect(EditorView.findFromDOM(screen.getByRole('textbox', { name: /result/i }))?.state.doc.toString()).toBe('ours\n');

    openFile('two.adoc');
    fireEvent.click(screen.getByRole('button', { name: /discard and open two\.adoc/i }));
    expect(details('two.adoc')).toBeInTheDocument();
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

  it('follows the flat list\'s order in list view', () => {
    renderPanel({ files: NESTED });
    expect(details('z.adoc')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Next unresolved file' }));
    expect(details('docs/b.adoc')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Next unresolved file' }));
    expect(details('docs/a.adoc')).toBeInTheDocument();
  });

  it('follows the folder tree\'s order in tree view, starting from the first unresolved file it shows', () => {
    renderPanel({ files: NESTED });
    fireEvent.click(screen.getByRole('button', { name: 'Folder tree' }));

    fireEvent.click(screen.getByRole('button', { name: 'Next unresolved file' }));
    expect(details('docs/a.adoc')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Next unresolved file' }));
    expect(details('docs/b.adoc')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Next unresolved file' }));
    expect(details('z.adoc')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Previous unresolved file' }));
    expect(details('docs/b.adoc')).toBeInTheDocument();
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
    fireEvent.keyDown(within(details('docs/a.adoc')).getByRole('button', { name: /^whole file$/i }), { key: 'Enter' });
    fireEvent.click(screen.getByTitle(/\(the right side\)$/));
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
    expect(within(fileList()).getByTitle('chapters/part-599.adoc')).toHaveAttribute('aria-current', 'true');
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
  it('calls undo when Undo pull is clicked', () => {
    const { undo } = renderPanel({ sideLabels: PULL_LABELS });
    fireEvent.click(screen.getByRole('button', { name: 'Undo pull' }));
    expect(undo).toHaveBeenCalled();
  });

  it('words a paused branch switch as a switch: its buttons and its instructions never mention a pull', () => {
    const { undo, complete } = renderPanel({ allResolved: true, sideLabels: SWITCH_LABELS });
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
    ['validation_error', 'Enter the merged content before saving.'],
    ['some_unmapped_code', "Couldn't resolve this file."],
  ])('maps %s to %s', (code, expectedMessage) => {
    expect(describeConflictFailure(new ApiError(422, code, 'server said so'))).toBe(expectedMessage);
  });

  it('falls back to the generic message for a non-ApiError', () => {
    expect(describeConflictFailure(new Error('boom'))).toBe("Couldn't resolve this file.");
  });
});
