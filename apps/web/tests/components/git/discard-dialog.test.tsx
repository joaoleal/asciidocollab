import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { DiscardableChangeDto, DiscardPreviewDto, FileDiffDto } from '@asciidocollab/shared';
import { describeDiscardFailure, DiscardDialog } from '@/components/git/discard-dialog';
import { CHANGES_VIEW_STORAGE_KEY } from '@/components/git/file-list';
import { DISCARD_RETRY_MS } from '@/hooks/use-discard-review';
import type { ProjectEventHandlers } from '@/hooks/use-file-tree-events';
import { discardChanges, getFileDiff, previewDiscard } from '@/lib/api/git';
import { ApiError } from '@/lib/api/transport';

jest.mock('@/lib/api/git', () => ({
  ...jest.requireActual('@/lib/api/git'),
  discardChanges: jest.fn(),
  previewDiscard: jest.fn(),
  getFileDiff: jest.fn(),
}));

let projectEvents: ProjectEventHandlers = {};
jest.mock('@/hooks/use-file-tree-events', () => ({
  useFileTreeEvents: (_projectId: string, handlers: ProjectEventHandlers) => {
    projectEvents = handlers;
  },
}));

const mockDiscard = jest.mocked(discardChanges);
const mockPreview = jest.mocked(previewDiscard);
const mockFileDiff = jest.mocked(getFileDiff);

/** A promise settled by hand, for looking at the dialog while a request is in flight. */
function deferred<Value>() {
  const { promise, resolve, reject } = Promise.withResolvers<Value>();
  promise.catch(() => undefined);
  return { promise, resolve, reject };
}

function change(path: string, overrides: Partial<DiscardableChangeDto> = {}): DiscardableChangeDto {
  return { path, changeType: 'modified', untracked: false, ...overrides };
}

function preview(fingerprint: string, ...paths: string[]): DiscardPreviewDto {
  return { changes: paths.map((path) => change(path)), fingerprint };
}

function fileDiff(path: string): FileDiffDto {
  return { path, status: 'modified', oldContent: 'before\n', newContent: 'after\n', isBinary: false, tooLarge: false };
}

function renderDiscard() {
  const onOpenChange = jest.fn();
  const onDone = jest.fn();
  const view = render(<DiscardDialog projectId="proj1" open onOpenChange={onOpenChange} onDone={onDone} />);
  return { ...view, onOpenChange, onDone };
}

function renderRestore() {
  const onOpenChange = jest.fn();
  const onDone = jest.fn();
  render(
    <DiscardDialog
      projectId="proj1"
      open
      mode="restore"
      path="a.adoc"
      commit="abc1234def"
      onOpenChange={onOpenChange}
      onDone={onDone}
    />,
  );
  return { onOpenChange, onDone };
}

const discardButton = () => screen.getByRole('button', { name: /^(Discard|Discarding…)$/ });
const restoreButton = () => screen.getByRole('button', { name: /^(Restore|Restoring…)$/ });
const fileList = () => screen.findByRole('tree', { name: 'Files to discard' });

/** Lets settled promises reach the screen. */
async function settle(): Promise<void> {
  await act(async () => undefined);
}

beforeEach(() => {
  jest.clearAllMocks();
  localStorage.clear();
  projectEvents = {};
  mockPreview.mockResolvedValue(preview('f1', 'a.adoc', 'b.adoc'));
  mockDiscard.mockResolvedValue({ ok: true });
  mockFileDiff.mockImplementation(async (_projectId, options) => fileDiff(options.path));
});

describe('DiscardDialog before the list is complete', () => {
  test('says it is checking and cannot be confirmed until the list has arrived', async () => {
    const pending = deferred<DiscardPreviewDto>();
    mockPreview.mockReturnValue(pending.promise);
    renderDiscard();

    expect(screen.getByRole('status')).toHaveTextContent('Checking for changes…');
    expect(discardButton()).toBeDisabled();
    fireEvent.click(discardButton());
    expect(mockDiscard).not.toHaveBeenCalled();

    await act(async () => pending.resolve(preview('f1', 'a.adoc')));

    expect(screen.queryByText('Checking for changes…')).not.toBeInTheDocument();
    expect(discardButton()).toBeEnabled();
  });

  test('keeps asking while recent changes are still being saved, and shows nothing partial', async () => {
    jest.useFakeTimers();
    mockPreview.mockRejectedValueOnce(new ApiError(409, 'changes_not_settled', 'wait'));
    renderDiscard();
    await settle();

    expect(screen.getByRole('status')).toHaveTextContent(/still being saved/);
    expect(discardButton()).toBeDisabled();

    await act(async () => jest.advanceTimersByTime(DISCARD_RETRY_MS));
    jest.useRealTimers();

    expect(await fileList()).toBeInTheDocument();
    expect(discardButton()).toBeEnabled();
  });

  test.each([
    [new ApiError(403, 'insufficient_role', 'no'), 'You need editor access to discard changes.'],
    [new ApiError(503, 'git_worker_unavailable', 'no'), 'The git service is unavailable. Try again shortly.'],
    [new ApiError(404, 'repository_not_connected', 'no'), 'This project has no connected repository.'],
    [new TypeError('Failed to fetch'), "Couldn't read the changes, so nothing can be discarded yet."],
  ])('says why the list could not be read, stays locked, and can try again (%s)', async (failure, message) => {
    mockPreview.mockRejectedValueOnce(failure);
    renderDiscard();

    expect(await screen.findByRole('alert')).toHaveTextContent(message);
    expect(screen.queryByText('Checking for changes…')).not.toBeInTheDocument();
    expect(discardButton()).toBeDisabled();

    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await fileList()).toBeInTheDocument();
    expect(discardButton()).toBeEnabled();
  });

  test('has nothing to confirm when every file matches the last commit', async () => {
    mockPreview.mockResolvedValue({ changes: [], fingerprint: 'f0' });
    renderDiscard();

    expect(await screen.findByText(/nothing to discard/i)).toBeInTheDocument();
    expect(discardButton()).toBeDisabled();
  });

  test('reads a fresh list every time it opens, and nothing while closed', async () => {
    const properties = { projectId: 'proj1', onOpenChange: jest.fn() };
    const { rerender } = render(<DiscardDialog {...properties} open={false} />);
    expect(mockPreview).not.toHaveBeenCalled();

    rerender(<DiscardDialog {...properties} open />);
    await fileList();
    rerender(<DiscardDialog {...properties} open={false} />);
    mockPreview.mockReturnValue(deferred<DiscardPreviewDto>().promise);
    rerender(<DiscardDialog {...properties} open />);

    expect(mockPreview).toHaveBeenCalledTimes(2);
    expect(screen.getByText('Checking for changes…')).toBeInTheDocument();
    expect(discardButton()).toBeDisabled();
  });
});

describe('DiscardDialog shows what will be lost', () => {
  test('states how many files of each kind, and that the loss is for good', async () => {
    mockPreview.mockResolvedValue({
      changes: [
        change('docs/old.adoc', { changeType: 'removed' }),
        change('fresh.adoc', { changeType: 'added', untracked: true }),
        change('guide.adoc'),
        change('moved.adoc', { changeType: 'renamed', previousPath: 'before.adoc' }),
      ],
      fingerprint: 'f1',
    });
    renderDiscard();

    expect(await screen.findByRole('heading', { name: 'Discard changes to 4 files?' })).toBeInTheDocument();
    expect(
      screen.getByText(/4 files, by anyone in the project, are lost for good: 1 modified, 1 deleted, 1 new, 1 renamed\./),
    ).toBeInTheDocument();
    const list = await fileList();
    for (const kind of ['Modified', 'Deleted', 'New', 'Renamed']) {
      expect(within(list).getByText(kind)).toBeInTheDocument();
    }
    expect(within(list).queryByRole('checkbox')).not.toBeInTheDocument();
  });

  test('names a single file in the title when only one changed', async () => {
    mockPreview.mockResolvedValue(preview('f1', 'a.adoc'));
    renderDiscard();
    expect(await screen.findByText('Discard changes to this file?')).toBeInTheDocument();
  });

  test("shows the first file's diff, and any other file's when it is picked", async () => {
    mockPreview.mockResolvedValue({
      changes: [change('a.adoc'), change('new/b.adoc', { changeType: 'renamed', previousPath: 'b.adoc' })],
      fingerprint: 'f1',
    });
    renderDiscard();

    const list = await fileList();
    await waitFor(() => expect(mockFileDiff).toHaveBeenCalledWith('proj1', { path: 'a.adoc' }));
    await waitFor(() => expect(screen.getByRole('dialog').querySelector('.cm-mergeView')).not.toBeNull());

    fireEvent.click(within(list).getByRole('treeitem', { name: /b\.adoc/ }));

    await waitFor(() => expect(mockFileDiff).toHaveBeenCalledWith('proj1', { path: 'new/b.adoc', oldPath: 'b.adoc' }));
    expect(await screen.findByText('goes back to b.adoc')).toBeInTheDocument();
  });

  test('draws the discard itself: what is there now goes away, what was committed comes back', async () => {
    renderDiscard();
    const region = await screen.findByRole('region', { name: 'What changes' });
    await waitFor(() => expect(region.querySelector('.cm-mergeView')).not.toBeNull());

    expect(within(region).getAllByRole('heading').map((heading) => heading.textContent)).toEqual(['Now', 'After discarding']);
    expect(region.querySelector('.cm-merge-a .cm-content')).toHaveTextContent('after');
    expect(region.querySelector('.cm-merge-b .cm-content')).toHaveTextContent('before');
    expect(region).not.toHaveTextContent(/green|red/i);

    fireEvent.click(within(region).getByRole('button', { name: 'Inline' }));
    expect(within(region).getByText(/^Now/)).toHaveTextContent('After discarding');
    localStorage.clear();
  });

  test('draws a restore from the file as it is now to the version of the chosen commit', async () => {
    mockPreview.mockResolvedValue(preview('f1', 'a.adoc'));
    mockFileDiff.mockImplementation(async (_projectId, { path, commit }) =>
      commit === undefined ? fileDiff(path) : { ...fileDiff(path), oldContent: 'its parent\n', newContent: 'long ago\n' },
    );
    renderRestore();
    const region = await screen.findByRole('region', { name: 'What changes' });
    await waitFor(() => expect(region.querySelector('.cm-mergeView')).not.toBeNull());

    expect(mockFileDiff).toHaveBeenCalledWith('proj1', { path: 'a.adoc', commit: 'abc1234def' });
    expect(within(region).getAllByRole('heading').map((heading) => heading.textContent)).toEqual(['Now', 'After restoring']);
    expect(region.querySelector('.cm-merge-a .cm-content')).toHaveTextContent('after');
    expect(region.querySelector('.cm-merge-b .cm-content')).toHaveTextContent('long ago');
  });

  test.each(['isBinary', 'tooLarge'] as const)('shows the placeholder when the restored version is %s', async (flag) => {
    mockPreview.mockResolvedValue(preview('f1', 'a.adoc'));
    mockFileDiff.mockImplementation(async (_projectId, { path, commit }) => ({ ...fileDiff(path), [flag]: commit !== undefined }));
    renderRestore();

    expect(await screen.findByText(flag === 'isBinary' ? /binary file/ : /too large/)).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Now' })).not.toBeInTheDocument();
  });

  test('says so in the diff pane when a diff cannot be read, and not as a stuck loading line', async () => {
    mockFileDiff.mockRejectedValue(new TypeError('Failed to fetch'));
    renderDiscard();

    expect(await screen.findByText("Couldn't load this file's diff.")).toBeInTheDocument();
    expect(screen.queryByText('Loading diff…')).not.toBeInTheDocument();
  });

  test('switches between the flat list and the folder tree, in the layout the commit dialog shares', async () => {
    localStorage.setItem(CHANGES_VIEW_STORAGE_KEY, 'tree');
    mockPreview.mockResolvedValue(preview('f1', 'docs/a.adoc', 'docs/b.adoc'));
    renderDiscard();

    const list = await fileList();
    expect(within(list).getByRole('button', { name: 'Collapse docs' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Flat list' }));
    expect(within(await fileList()).queryByRole('button', { name: 'Collapse docs' })).not.toBeInTheDocument();
  });

  test('scales to thousands of changes: only a window of rows is mounted', async () => {
    const paths = Array.from({ length: 5000 }, (_, index) => `chapters/part-${String(index).padStart(4, '0')}.adoc`);
    mockPreview.mockResolvedValue(preview('f1', ...paths));
    renderDiscard();

    expect(await screen.findByRole('heading', { name: 'Discard changes to 5,000 files?' })).toBeInTheDocument();
    expect(within(await fileList()).getAllByRole('treeitem').length).toBeLessThan(40);
  });
});

/** Opens the dialog on two files, then lets a colleague's change arrive with the given list behind it. */
async function openThenChange(next: Promise<DiscardPreviewDto>) {
  const view = renderDiscard();
  await fileList();
  mockPreview.mockReturnValue(next);
  await act(async () => projectEvents.onContentChanged?.({ type: 'content-changed', fileNodeId: 'n1' }));
  return view;
}

describe('DiscardDialog when the project changes while it is open', () => {
  test('locks at once, and unlocks when the list turns out unchanged', async () => {
    const recheck = deferred<DiscardPreviewDto>();
    await openThenChange(recheck.promise);

    expect(discardButton()).toBeDisabled();
    expect(screen.getByText(/checking the list again/i)).toBeInTheDocument();

    await act(async () => recheck.resolve(preview('f1', 'a.adoc', 'b.adoc')));

    expect(discardButton()).toBeEnabled();
    expect(screen.queryByText(/checking the list again/i)).not.toBeInTheDocument();
  });

  test('never swaps the list silently: the new one appears only when the user asks to review it', async () => {
    await openThenChange(Promise.resolve(preview('f2', 'a.adoc', 'b.adoc', 'c.adoc')));

    expect(screen.getByRole('alert')).toHaveTextContent(/files changed since this list was shown/i);
    expect(discardButton()).toBeDisabled();
    expect(within(await fileList()).getAllByRole('treeitem')).toHaveLength(2);

    fireEvent.click(screen.getByRole('button', { name: 'Review the updated list' }));

    expect(within(await fileList()).getAllByRole('treeitem')).toHaveLength(3);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    fireEvent.click(discardButton());
    await waitFor(() =>
      expect(mockDiscard).toHaveBeenCalledWith('proj1', { paths: ['a.adoc', 'b.adoc', 'c.adoc'], fingerprint: 'f2' }),
    );
  });

  test("reads a file's diff again for the updated list", async () => {
    await openThenChange(Promise.resolve(preview('f2', 'a.adoc', 'b.adoc')));
    expect(mockFileDiff).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: 'Review the updated list' }));

    await waitFor(() => expect(mockFileDiff).toHaveBeenCalledTimes(2));
  });

  test('a change during the first read keeps the button locked until a read started after it agrees', async () => {
    const first = deferred<DiscardPreviewDto>();
    const second = deferred<DiscardPreviewDto>();
    mockPreview.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    renderDiscard();
    act(() => projectEvents.onTreeChanged?.({ type: 'tree-changed' }));

    await act(async () => first.resolve(preview('f1', 'a.adoc')));
    expect(await fileList()).toBeInTheDocument();
    expect(discardButton()).toBeDisabled();

    await act(async () => second.resolve(preview('f1', 'a.adoc')));
    expect(discardButton()).toBeEnabled();
  });

  test.each([
    ['a file being created, moved or deleted', () => projectEvents.onFileTreeEvent?.({
      type: 'deleted', fileNodeId: 'n1', nodeType: 'file', name: 'a.adoc', path: '/a.adoc', parentId: null,
    })],
    ['an agent’s file', () => projectEvents.onAgentFileChanged?.({ type: 'agent-file-changed', change: 'replaced', fileNodeId: 'n1', grantId: 'g1', approved: true })],
    ['a commit', () => projectEvents.onGitStateChanged?.({ type: 'git-state-changed' })],
    ['the event stream coming back after a gap', () => projectEvents.onConnected?.()],
  ])('checks again after %s', async (_name, announce) => {
    renderDiscard();
    await fileList();
    mockPreview.mockReturnValue(deferred<DiscardPreviewDto>().promise);

    act(() => announce());

    expect(mockPreview).toHaveBeenCalledTimes(2);
    expect(discardButton()).toBeDisabled();
  });

  test('a list that can no longer be read keeps the button locked', async () => {
    await openThenChange(Promise.reject(new TypeError('Failed to fetch')));

    expect(screen.getByRole('alert')).toHaveTextContent("Couldn't read the changes");
    expect(discardButton()).toBeDisabled();
  });
});

describe('DiscardDialog confirming', () => {
  test('sends exactly the reviewed paths with their fingerprint, then closes', async () => {
    const { onOpenChange, onDone } = renderDiscard();
    await fileList();
    fireEvent.click(discardButton());

    await waitFor(() => expect(onDone).toHaveBeenCalled());
    expect(mockDiscard).toHaveBeenCalledWith('proj1', { paths: ['a.adoc', 'b.adoc'], fingerprint: 'f1' });
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  test('shows the request running, and cannot be pressed twice', async () => {
    mockDiscard.mockReturnValue(deferred<{ ok: true }>().promise);
    renderDiscard();
    await fileList();
    fireEvent.click(discardButton());

    expect(discardButton()).toHaveTextContent('Discarding…');
    fireEvent.click(discardButton());
    expect(mockDiscard).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeDisabled();
  });

  test('a refusal because the files changed says nothing was discarded and asks to review the new list', async () => {
    const { onOpenChange } = renderDiscard();
    await fileList();
    mockDiscard.mockRejectedValueOnce(new ApiError(409, 'changes_outdated', 'changed'));
    mockPreview.mockResolvedValue(preview('f2', 'a.adoc', 'b.adoc', 'c.adoc'));
    fireEvent.click(discardButton());

    expect(await screen.findByRole('alert')).toHaveTextContent(/nothing was discarded: the files changed/i);
    expect(discardButton()).toBeDisabled();
    expect(onOpenChange).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Review the updated list' }));
    expect(within(await fileList()).getAllByRole('treeitem')).toHaveLength(3);
    expect(discardButton()).toBeEnabled();
  });

  test.each([
    ['insufficient_role', 'You need editor access to discard changes.'],
    ['git_worker_unavailable', 'The git service is unavailable. Try again shortly.'],
    ['some_unmapped_code', "Couldn't discard the changes."],
  ])('maps the %s error code to a friendly message and keeps the dialog open', async (code, expectedMessage) => {
    mockDiscard.mockRejectedValueOnce(new ApiError(409, code, 'server said so'));
    const { onOpenChange } = renderDiscard();
    await fileList();
    fireEvent.click(discardButton());
    expect(await screen.findByRole('alert')).toHaveTextContent(expectedMessage);
    expect(onOpenChange).not.toHaveBeenCalledWith(false);
  });

  test('shows a generic message when the request never reaches the server', async () => {
    mockDiscard.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    renderDiscard();
    await fileList();
    fireEvent.click(discardButton());
    expect(await screen.findByRole('alert')).toHaveTextContent("Couldn't discard the changes.");
    expect(discardButton()).toBeEnabled();
  });

  test.each(['resolve', 'reject'] as const)('a request that settles (%s) after dismissal reports nothing', async (how) => {
    const pending = deferred<{ ok: true }>();
    mockDiscard.mockReturnValue(pending.promise);
    const { onDone, onOpenChange, unmount } = renderDiscard();
    await fileList();
    fireEvent.click(discardButton());
    unmount();

    await act(async () => {
      if (how === 'resolve') pending.resolve({ ok: true });
      else pending.reject(new ApiError(409, 'git_worker_unavailable', 'nope'));
    });

    expect(onDone).not.toHaveBeenCalled();
    expect(onOpenChange).not.toHaveBeenCalled();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  test('closes on a successful discard even when no completion callback was given', async () => {
    const onOpenChange = jest.fn();
    render(<DiscardDialog projectId="proj1" open onOpenChange={onOpenChange} />);
    await fileList();
    fireEvent.click(discardButton());
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
  });
});

describe('DiscardDialog dismissal', () => {
  test('closes on Cancel without discarding', async () => {
    const { onOpenChange } = renderDiscard();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onOpenChange).toHaveBeenCalledWith(false);
    await settle();
    expect(mockDiscard).not.toHaveBeenCalled();
  });

  test('stays open on Escape and on an outside click', async () => {
    const { onOpenChange } = renderDiscard();
    await fileList();
    fireEvent.keyDown(document, { key: 'Escape' });
    // The outside-pointer listener is registered a macrotask after the dialog mounts.
    await act(async () => {
      await new Promise((resolve) => {
        setTimeout(resolve, 0);
      });
    });
    fireEvent.pointerDown(document.body, { button: 0, ctrlKey: false });

    expect(onOpenChange).not.toHaveBeenCalled();
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });

  test('the confirm button is the destructive one, and the dialog has a description', async () => {
    renderDiscard();
    await fileList();
    expect(discardButton()).toHaveClass('bg-destructive');
    expect(screen.getByRole('dialog')).toHaveAccessibleDescription(/last commit/i);
  });
});

describe('DiscardDialog restore mode', () => {
  test("shows the file's uncommitted changes as lost, then sends the file, commit and fingerprint", async () => {
    mockPreview.mockResolvedValue(preview('r1', 'a.adoc'));
    const { onOpenChange, onDone } = renderRestore();

    expect(mockPreview).toHaveBeenCalledWith('proj1', { path: 'a.adoc', commit: 'abc1234def' });
    expect(restoreButton()).toBeDisabled();
    expect(await screen.findByText(/Uncommitted changes to a\.adoc, by anyone in the project, are lost for good/)).toBeInTheDocument();
    await waitFor(() => expect(mockFileDiff).toHaveBeenCalledWith('proj1', { path: 'a.adoc' }));

    fireEvent.click(restoreButton());
    await waitFor(() => expect(onDone).toHaveBeenCalled());
    expect(mockDiscard).toHaveBeenCalledWith('proj1', { path: 'a.adoc', commit: 'abc1234def', fingerprint: 'r1' });
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  test('says nothing is lost when the file has no uncommitted changes, and can still restore', async () => {
    mockPreview.mockResolvedValue({ changes: [], fingerprint: 'r0' });
    renderRestore();

    expect(await screen.findByText(/no uncommitted changes, so nothing is lost/i)).toBeInTheDocument();
    expect(restoreButton()).toBeEnabled();
  });
});

describe('describeDiscardFailure', () => {
  test.each([
    ['insufficient_role', 'discard', 'You need editor access to discard changes.'],
    ['insufficient_role', 'restore', 'You need editor access to restore this file.'],
    ['git_worker_unavailable', 'discard', 'The git service is unavailable. Try again shortly.'],
    ['repository_not_connected', 'discard', 'This project has no connected repository.'],
    ['git_operation_in_progress', 'discard', 'Another git operation is still running, so nothing was discarded. Press Discard again when it finishes.'],
    ['git_operation_in_progress', 'restore', 'Another git operation is still running, so nothing was restored. Press Restore again when it finishes.'],
    ['changes_not_settled', 'discard', 'Recent changes are still being saved, so nothing was discarded. Press Discard again in a moment.'],
    ['changes_not_settled', 'restore', 'Recent changes are still being saved, so nothing was restored. Press Restore again in a moment.'],
    ['landing_unfinished', 'discard', 'Git is done, but not every file here shows it yet. The rest follows by itself in a moment; until then the project is locked.'],
    ['some_unmapped_code', 'discard', "Couldn't discard the changes."],
    ['some_unmapped_code', 'restore', "Couldn't restore the file."],
  ] as const)('maps %s (%s) to %s', (code, mode, expectedMessage) => {
    expect(describeDiscardFailure(new ApiError(409, code, 'server said so'), mode)).toBe(expectedMessage);
  });

  test('falls back to the generic discard message for a non-ApiError', () => {
    expect(describeDiscardFailure(new Error('boom'), 'discard')).toBe("Couldn't discard the changes.");
  });
});
