import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { CommitDialog } from '@/components/git/commit-dialog';
import { ApiError } from '@/lib/api/transport';
import { nestedScrollers } from '../../helpers/scrolling';

/** Placeholder for a deferred handle before its promise executor assigns the real one. */
const noop = () => undefined;

const mockGetGitStatus = jest.fn();
const mockCommitChanges = jest.fn();

jest.mock('@/lib/api/git', () => ({
  ...jest.requireActual('@/lib/api/git'),
  getGitStatus: (...parameters: unknown[]) => mockGetGitStatus(...parameters),
  commitChanges: (...parameters: unknown[]) => mockCommitChanges(...parameters),
}));

jest.mock('next/navigation', () => ({
  useRouter: () => ({ push: jest.fn() }),
}));

const STATUS_WITH_STAGED = {
  branch: 'main',
  syncStatus: 'UP_TO_DATE',
  ahead: 0,
  behind: 0,
  lastSyncAt: null,
  staged: [
    { path: 'chapter-1.adoc', changeType: 'modified' },
    { path: 'images/diagram.png', changeType: 'added' },
  ],
  unstaged: [],
  untracked: [],
  conflicted: [],
};

const STATUS_WITH_NOTHING_PENDING = {
  ...STATUS_WITH_STAGED,
  staged: [],
  unstaged: [],
  untracked: [],
  conflicted: [],
};

const STATUS_WITH_UNSTAGED_AND_UNTRACKED = {
  ...STATUS_WITH_STAGED,
  staged: [],
  unstaged: [{ path: 'chapter-2.adoc', changeType: 'modified' }],
  untracked: [{ path: 'notes.adoc', changeType: 'added' }],
  conflicted: [{ path: 'conflicted.adoc', changeType: 'modified' }],
};

function renderDialog(overrides: Partial<{ onOpenChange: (open: boolean) => void; onCommitted: () => void }> = {}) {
  const onOpenChange = overrides.onOpenChange ?? jest.fn();
  const onCommitted = overrides.onCommitted ?? jest.fn();
  const view = render(<CommitDialog projectId="proj1" open onOpenChange={onOpenChange} onCommitted={onCommitted} />);
  return { onOpenChange, onCommitted, unmount: view.unmount };
}

/** A never-settling promise plus the handles that settle it, for driving in-flight request states. */
function deferred(): { promise: Promise<unknown>; resolve: (value: unknown) => void; reject: (reason: unknown) => void } {
  let resolve: (value: unknown) => void = noop;
  let reject: (reason: unknown) => void = noop;
  const promise = new Promise<unknown>((resolveIt, rejectIt) => {
    resolve = resolveIt;
    reject = rejectIt;
  });
  promise.catch(() => undefined);
  return { promise, resolve, reject };
}

const messageField = () => screen.getByLabelText(/commit message/i);
const submitButton = () => screen.getByRole('button', { name: /^(Commit|Committing…)$/ });

beforeEach(() => {
  jest.clearAllMocks();
  mockGetGitStatus.mockResolvedValue(STATUS_WITH_STAGED);
  mockCommitChanges.mockResolvedValue({
    commit: { hash: 'abc123', message: 'msg', authorUserId: 'user1', authoredAt: '2026-08-24T00:00:00Z' },
  });
});

describe('CommitDialog changes list', () => {
  test('fetches and lists the pending changes on open', async () => {
    renderDialog();
    expect(await screen.findByText('chapter-1.adoc')).toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: 'images/diagram.png' })).toBeInTheDocument();
    expect(mockGetGitStatus).toHaveBeenCalledWith('proj1');
  });

  test('lists unstaged and untracked changes but excludes conflicted ones', async () => {
    mockGetGitStatus.mockResolvedValue(STATUS_WITH_UNSTAGED_AND_UNTRACKED);
    renderDialog();
    expect(await screen.findByText('chapter-2.adoc')).toBeInTheDocument();
    expect(screen.getByText('notes.adoc')).toBeInTheDocument();
    expect(screen.queryByText('conflicted.adoc')).not.toBeInTheDocument();
    fireEvent.change(messageField(), { target: { value: 'Commit my edits' } });
    expect(submitButton()).toBeEnabled();
  });

  test('shows a muted hint and disables the Commit button when nothing is pending', async () => {
    mockGetGitStatus.mockResolvedValue(STATUS_WITH_NOTHING_PENDING);
    renderDialog();
    expect(await screen.findByText(/nothing to commit/i)).toBeInTheDocument();
    fireEvent.change(messageField(), { target: { value: 'Some message' } });
    expect(submitButton()).toBeDisabled();
  });
});

describe('CommitDialog submission', () => {
  test('disables submit until a message is entered and something is staged', async () => {
    renderDialog();
    await screen.findByText('chapter-1.adoc');
    expect(submitButton()).toBeDisabled();
    fireEvent.change(messageField(), { target: { value: '  ' } });
    expect(submitButton()).toBeDisabled();
    fireEvent.change(messageField(), { target: { value: 'Fix typo' } });
    expect(submitButton()).toBeEnabled();
  });

  test('commits the trimmed message', async () => {
    renderDialog();
    await screen.findByText('chapter-1.adoc');
    fireEvent.change(messageField(), { target: { value: '  Fix typo  ' } });
    fireEvent.click(submitButton());
    await waitFor(() => expect(mockCommitChanges).toHaveBeenCalledWith('proj1', 'Fix typo'));
  });

  test('calls onCommitted and closes the dialog on success', async () => {
    const { onOpenChange, onCommitted } = renderDialog();
    await screen.findByText('chapter-1.adoc');
    fireEvent.change(messageField(), { target: { value: 'Fix typo' } });
    fireEvent.click(submitButton());
    await waitFor(() => expect(onCommitted).toHaveBeenCalled());
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  test('disables submit while the request is in flight', async () => {
    mockCommitChanges.mockReturnValueOnce(new Promise(() => undefined));
    renderDialog();
    await screen.findByText('chapter-1.adoc');
    fireEvent.change(messageField(), { target: { value: 'Fix typo' } });
    fireEvent.click(submitButton());
    const button = await screen.findByRole('button', { name: 'Committing…' });
    expect(button).toBeDisabled();
  });

  test('disables Cancel while the request is in flight so an in-flight commit is not abandoned', async () => {
    mockCommitChanges.mockReturnValueOnce(new Promise(() => undefined));
    renderDialog();
    await screen.findByText('chapter-1.adoc');
    fireEvent.change(messageField(), { target: { value: 'Fix typo' } });
    fireEvent.click(submitButton());
    await screen.findByRole('button', { name: 'Committing…' });
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeDisabled();
  });

  test.each([
    ['empty_commit_message', 'A commit message is required.'],
    ['nothing_staged', 'There are no staged changes to commit.'],
    ['git_operation_in_progress', 'A git operation is already in progress. Try again shortly.'],
    ['insufficient_role', 'You need editor access to commit.'],
    ['git_worker_unavailable', 'The git service is unavailable. Try again shortly.'],
    ['some_unmapped_code', "Couldn't create the commit."],
  ])('maps the %s error code to a friendly message and keeps the dialog open', async (code, expectedMessage) => {
    mockCommitChanges.mockRejectedValueOnce(new ApiError(409, code, 'server said so'));
    const { onOpenChange } = renderDialog();
    await screen.findByText('chapter-1.adoc');
    fireEvent.change(messageField(), { target: { value: 'Fix typo' } });
    fireEvent.click(submitButton());
    expect(await screen.findByText(expectedMessage)).toBeInTheDocument();
    expect(onOpenChange).not.toHaveBeenCalledWith(false);
  });

  test('includes the path from a live_content_flush_failed refusal when present', async () => {
    mockCommitChanges.mockRejectedValueOnce(
      new ApiError(409, 'live_content_flush_failed', 'server said so', undefined, { path: 'chapter-1.adoc' }),
    );
    renderDialog();
    await screen.findByText('chapter-1.adoc');
    fireEvent.change(messageField(), { target: { value: 'Fix typo' } });
    fireEvent.click(submitButton());
    expect(await screen.findByText(/chapter-1\.adoc/)).toBeInTheDocument();
  });

  test('names no file when a live_content_flush_failed refusal carries no path', async () => {
    mockCommitChanges.mockRejectedValueOnce(new ApiError(409, 'live_content_flush_failed', 'server said so'));
    renderDialog();
    await screen.findByText('chapter-1.adoc');
    fireEvent.change(messageField(), { target: { value: 'Fix typo' } });
    fireEvent.click(submitButton());

    expect(await screen.findByRole('alert')).toHaveTextContent(
      "Couldn't read the latest content for a file — try again.",
    );
  });

  test("shows the first line of a refusing repository hook's output", async () => {
    mockCommitChanges.mockRejectedValueOnce(
      new ApiError(422, 'commit_hook_rejected', 'A repository hook refused the commit', undefined, {
        hookMessage: 'Commit message must reference a ticket',
      }),
    );
    renderDialog();
    await screen.findByText('chapter-1.adoc');
    fireEvent.change(messageField(), { target: { value: 'Fix typo' } });
    fireEvent.click(submitButton());

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'A repository hook refused the commit: Commit message must reference a ticket',
    );
  });

  test('says a hook refused the commit even when the hook printed nothing', async () => {
    mockCommitChanges.mockRejectedValueOnce(new ApiError(422, 'commit_hook_rejected', 'A repository hook refused the commit'));
    renderDialog();
    await screen.findByText('chapter-1.adoc');
    fireEvent.change(messageField(), { target: { value: 'Fix typo' } });
    fireEvent.click(submitButton());

    expect(await screen.findByRole('alert')).toHaveTextContent('A repository hook refused the commit.');
  });

  test('says git itself failed, and that nothing was committed, for a git command failure', async () => {
    mockCommitChanges.mockRejectedValueOnce(new ApiError(500, 'git_command_failed', 'The git command failed to complete'));
    renderDialog();
    await screen.findByText('chapter-1.adoc');
    fireEvent.change(messageField(), { target: { value: 'Fix typo' } });
    fireEvent.click(submitButton());

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent("Git couldn't create the commit. Nothing was committed");
    expect(alert.nextElementSibling).toContainElement(submitButton());
  });

  test('shows a generic message when the commit never reaches the server', async () => {
    mockCommitChanges.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    renderDialog();
    await screen.findByText('chapter-1.adoc');
    fireEvent.change(messageField(), { target: { value: 'Fix typo' } });
    fireEvent.click(submitButton());

    expect(await screen.findByRole('alert')).toHaveTextContent("Couldn't create the commit.");
    expect(submitButton()).toBeEnabled();
  });

  test('submitting with a blank message commits nothing', async () => {
    renderDialog();
    await screen.findByText('chapter-1.adoc');
    const form = messageField().closest('form');
    expect(form).not.toBeNull();

    await act(async () => {
      if (form) fireEvent.submit(form);
    });

    expect(mockCommitChanges).not.toHaveBeenCalled();
  });

  test('closes on a successful commit even when no committed callback was given', async () => {
    const onOpenChange = jest.fn();
    render(<CommitDialog projectId="proj1" open onOpenChange={onOpenChange} />);
    await screen.findByText('chapter-1.adoc');
    fireEvent.change(messageField(), { target: { value: 'Fix typo' } });
    fireEvent.click(submitButton());

    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
  });
});

describe('CommitDialog change loading failures', () => {
  test('reports a refused changes load without leaving the dialog on loading', async () => {
    mockGetGitStatus.mockRejectedValue(new ApiError(500, 'internal_error', 'boom'));
    renderDialog();

    expect(await screen.findByRole('alert')).toHaveTextContent('Failed to load changes.');
    expect(screen.queryByText(/loading changes/i)).not.toBeInTheDocument();
    expect(screen.getByText(/nothing to commit/i)).toBeInTheDocument();
  });

  test('reports a changes load that never reaches the server', async () => {
    mockGetGitStatus.mockRejectedValue(new TypeError('Failed to fetch'));
    renderDialog();

    expect(await screen.findByRole('alert')).toHaveTextContent('Failed to load changes.');
    expect(screen.queryByText(/loading changes/i)).not.toBeInTheDocument();
  });

  test('drops a changes result that arrives after dismissal', async () => {
    const pending = deferred();
    mockGetGitStatus.mockReturnValue(pending.promise);
    const { unmount } = renderDialog();
    expect(screen.getByText(/loading changes/i)).toBeInTheDocument();

    unmount();
    await act(async () => {
      pending.resolve(STATUS_WITH_STAGED);
    });

    expect(screen.queryByText('chapter-1.adoc')).not.toBeInTheDocument();
  });

  test('drops a staged-changes failure that arrives after dismissal', async () => {
    const pending = deferred();
    mockGetGitStatus.mockReturnValue(pending.promise);
    const { unmount } = renderDialog();

    unmount();
    await act(async () => {
      pending.reject(new TypeError('Failed to fetch'));
    });

    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });
});

describe('CommitDialog commits that settle after dismissal', () => {
  test('a commit that resolves after dismissal reports nothing', async () => {
    const pending = deferred();
    mockCommitChanges.mockReturnValue(pending.promise);
    const { onCommitted, unmount } = renderDialog();
    await screen.findByText('chapter-1.adoc');
    fireEvent.change(messageField(), { target: { value: 'Fix typo' } });
    fireEvent.click(submitButton());
    await waitFor(() => expect(mockCommitChanges).toHaveBeenCalled());

    unmount();
    await act(async () => {
      pending.resolve({ commit: { hash: 'abc123', message: 'Fix typo', authoredAt: '2026-08-24T00:00:00Z' } });
    });

    expect(onCommitted).not.toHaveBeenCalled();
  });

  test('a commit refused after dismissal shows no error', async () => {
    const pending = deferred();
    mockCommitChanges.mockReturnValue(pending.promise);
    const { unmount } = renderDialog();
    await screen.findByText('chapter-1.adoc');
    fireEvent.change(messageField(), { target: { value: 'Fix typo' } });
    fireEvent.click(submitButton());
    await waitFor(() => expect(mockCommitChanges).toHaveBeenCalled());

    unmount();
    await act(async () => {
      pending.reject(new ApiError(409, 'nothing_staged', 'nope'));
    });

    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });
});

describe('CommitDialog dismissal', () => {
  test('closes on Cancel without committing', async () => {
    const { onOpenChange } = renderDialog();
    await screen.findByText('chapter-1.adoc');
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(mockCommitChanges).not.toHaveBeenCalled();
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  test('stays open on Escape', async () => {
    const { onOpenChange } = renderDialog();
    await screen.findByText('chapter-1.adoc');
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onOpenChange).not.toHaveBeenCalled();
  });

  test('stays open when a pointer goes down outside it', async () => {
    const { onOpenChange } = renderDialog();
    await screen.findByText('chapter-1.adoc');
    await act(async () => {
      await new Promise((resolve) => {
        setTimeout(resolve, 0);
      });
    });

    fireEvent.pointerDown(document.body, { button: 0, ctrlKey: false });

    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(onOpenChange).not.toHaveBeenCalled();
  });
});

describe('CommitDialog accessibility', () => {
  test('wires the dialog description via aria-describedby', async () => {
    renderDialog();
    await screen.findByText('chapter-1.adoc');
    const dialog = screen.getByRole('dialog');
    const describedById = dialog.getAttribute('aria-describedby');
    expect(describedById).toBeTruthy();
    expect(document.querySelector(`#${describedById}`)).toHaveTextContent(/enter a message to commit/i);
  });
});

const STATUS_WITH_EVERY_KIND = {
  ...STATUS_WITH_STAGED,
  staged: [
    { path: 'book/new.adoc', changeType: 'added' },
    { path: 'book/moved.adoc', previousPath: 'book/original.adoc', changeType: 'renamed' },
    { path: 'book/copy.adoc', previousPath: 'book/source.adoc', changeType: 'copied' },
    { path: 'old.adoc', changeType: 'removed' },
  ],
  unstaged: [{ path: 'book/ch1/intro.adoc', changeType: 'modified' }],
  untracked: [{ path: 'book/ch1/notes.adoc', changeType: 'added' }],
  conflicted: [],
};

/** Every row's file/folder checkbox, by accessible name. */
const checkbox = (name: string) => screen.getByRole('checkbox', { name });

/** The list row holding the checkbox of the given name. */
function rowOf(name: string): HTMLElement {
  const row = checkbox(name).closest<HTMLElement>('[role="treeitem"]');
  if (!row) throw new Error(`no row for ${name}`);
  return row;
}

describe('CommitDialog change kinds', () => {
  test('labels every change with its kind, so colour is never the only cue', async () => {
    mockGetGitStatus.mockResolvedValue(STATUS_WITH_EVERY_KIND);
    renderDialog();
    await screen.findByText('new.adoc');

    for (const label of ['Added', 'Modified', 'Deleted', 'Renamed', 'Copied', 'Untracked']) {
      expect(screen.getByTitle(label)).toBeInTheDocument();
    }
  });

  test('shows where a renamed or copied file came from', async () => {
    mockGetGitStatus.mockResolvedValue(STATUS_WITH_EVERY_KIND);
    renderDialog();
    expect(await screen.findByText('← book/original.adoc')).toBeInTheDocument();
    expect(screen.getByText('← book/source.adoc')).toBeInTheDocument();
  });
});

describe('CommitDialog selection', () => {
  test('starts with every change selected and commits them all without naming paths', async () => {
    renderDialog();
    await screen.findByText('chapter-1.adoc');
    expect(checkbox('chapter-1.adoc')).toBeChecked();
    expect(checkbox('images/diagram.png')).toBeChecked();
    expect(screen.getByText('2 of 2 selected')).toBeInTheDocument();

    fireEvent.change(messageField(), { target: { value: 'Fix typo' } });
    fireEvent.click(submitButton());

    await waitFor(() => expect(mockCommitChanges).toHaveBeenCalledWith('proj1', 'Fix typo'));
  });

  test('commits only the changes still selected', async () => {
    renderDialog();
    await screen.findByText('chapter-1.adoc');
    fireEvent.click(checkbox('chapter-1.adoc'));
    expect(screen.getByText('1 of 2 selected')).toBeInTheDocument();

    fireEvent.change(messageField(), { target: { value: 'Only the image' } });
    fireEvent.click(submitButton());

    await waitFor(() =>
      expect(mockCommitChanges).toHaveBeenCalledWith('proj1', 'Only the image', ['images/diagram.png']),
    );
  });

  test('cannot commit once nothing is selected', async () => {
    renderDialog();
    await screen.findByText('chapter-1.adoc');
    fireEvent.change(messageField(), { target: { value: 'Fix typo' } });
    fireEvent.click(checkbox('chapter-1.adoc'));
    fireEvent.click(checkbox('images/diagram.png'));

    expect(submitButton()).toBeDisabled();
  });
});

describe('CommitDialog folder tree', () => {
  beforeEach(() => localStorage.clear());

  test('nests the changes under their folders, each folder counting its files', async () => {
    mockGetGitStatus.mockResolvedValue(STATUS_WITH_EVERY_KIND);
    renderDialog();
    await screen.findByText('new.adoc');
    fireEvent.click(screen.getByRole('button', { name: 'Folder tree' }));

    expect(screen.getByRole('button', { name: 'Folder tree' })).toHaveAttribute('aria-pressed', 'true');
    expect(checkbox('book')).toBeChecked();
    expect(checkbox('book/ch1')).toBeChecked();
    expect(within(rowOf('book')).getByText('5')).toBeInTheDocument();
  });

  test('a folder checkbox clears or selects every file beneath it at once, showing the mixed state between', async () => {
    mockGetGitStatus.mockResolvedValue(STATUS_WITH_EVERY_KIND);
    renderDialog();
    await screen.findByText('new.adoc');
    fireEvent.click(screen.getByRole('button', { name: 'Folder tree' }));

    fireEvent.click(checkbox('book/ch1'));
    expect(checkbox('book/ch1/intro.adoc')).not.toBeChecked();
    expect(checkbox('book/ch1/notes.adoc')).not.toBeChecked();
    expect(checkbox('book')).toBePartiallyChecked();
    expect(within(rowOf('book')).getByText('3/5')).toBeInTheDocument();

    fireEvent.click(checkbox('book'));
    expect(checkbox('book')).toBeChecked();
    expect(checkbox('book/ch1/intro.adoc')).toBeChecked();

    fireEvent.click(checkbox('book'));
    expect(checkbox('book')).not.toBeChecked();
    expect(screen.getByText('1 of 6 selected')).toBeInTheDocument();
  });

  test('collapsing a folder hides what is inside it', async () => {
    mockGetGitStatus.mockResolvedValue(STATUS_WITH_EVERY_KIND);
    renderDialog();
    await screen.findByText('new.adoc');
    fireEvent.click(screen.getByRole('button', { name: 'Folder tree' }));

    fireEvent.click(screen.getByRole('button', { name: 'Collapse book/ch1' }));

    expect(screen.queryByRole('checkbox', { name: 'book/ch1/intro.adoc' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Expand book/ch1' })).toHaveAttribute('aria-expanded', 'false');
  });

  test('remembers the chosen layout the next time the dialog opens', async () => {
    const first = renderDialog();
    await screen.findByText('chapter-1.adoc');
    fireEvent.click(screen.getByRole('button', { name: 'Folder tree' }));
    first.unmount();

    renderDialog();
    await screen.findByText('chapter-1.adoc');

    expect(screen.getByRole('button', { name: 'Folder tree' })).toHaveAttribute('aria-pressed', 'true');
    expect(checkbox('images')).toBeInTheDocument();
  });
});

describe('CommitDialog with thousands of changes', () => {
  test('mounts only a window of rows, and moves the window as the list scrolls', async () => {
    const many = Array.from({ length: 5000 }, (_, index) => ({
      path: `docs/part-${String(index).padStart(4, '0')}.adoc`,
      changeType: 'modified',
    }));
    mockGetGitStatus.mockResolvedValue({ ...STATUS_WITH_STAGED, staged: [], unstaged: many });
    renderDialog();
    await screen.findByText('part-0000.adoc');

    const list = screen.getByTestId('pending-changes-list');
    const mounted = within(list).getAllByTestId('file-list-row');
    expect(mounted.length).toBeGreaterThan(5);
    expect(mounted.length).toBeLessThan(60);
    expect(screen.getByText('5000 of 5000 selected')).toBeInTheDocument();
    expect(screen.queryByText('part-4999.adoc')).not.toBeInTheDocument();

    list.scrollTop = 4999 * 26;
    fireEvent.scroll(list);

    expect(await screen.findByText('part-4999.adoc')).toBeInTheDocument();
    expect(screen.queryByText('part-0000.adoc')).not.toBeInTheDocument();
    expect(within(list).getAllByTestId('file-list-row').length).toBeLessThan(60);
  });
});

/** The "Ignored files" section's expand/collapse button. */
const ignoredToggle = () => screen.getByRole('button', { name: /ignored files/i });

/** Answers the main status read plainly and the ignored read (`includeIgnored`) with `ignored`. */
function answerIgnoredWith(ignored: unknown): void {
  mockGetGitStatus.mockImplementation(async (_projectId: string, options?: { includeIgnored?: boolean }) =>
    options?.includeIgnored ? { ...STATUS_WITH_STAGED, ignored } : STATUS_WITH_STAGED,
  );
}

describe('CommitDialog ignored files', () => {
  test('stays collapsed, but already shows how many entries are ignored', async () => {
    answerIgnoredWith({ paths: ['build/', 'debug.log'], truncated: false, totalCount: 2 });
    renderDialog();
    await screen.findByText('chapter-1.adoc');

    await waitFor(() => expect(ignoredToggle()).toHaveTextContent('Ignored files (2)'));
    expect(ignoredToggle()).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('tree', { name: 'Ignored files' })).not.toBeInTheDocument();
    expect(mockGetGitStatus).toHaveBeenCalledWith('proj1');
    expect(mockGetGitStatus).toHaveBeenCalledWith('proj1', { includeIgnored: true });
  });

  test('lists the ignored paths when opened, a wholly ignored folder as one folder row, without any way to select them', async () => {
    answerIgnoredWith({ paths: ['build/', 'debug.log'], truncated: false, totalCount: 2 });
    renderDialog();
    await screen.findByText('chapter-1.adoc');
    await waitFor(() => expect(ignoredToggle()).toHaveTextContent('(2)'));

    fireEvent.click(ignoredToggle());

    const listing = screen.getByRole('tree', { name: 'Ignored files' });
    expect(within(listing).getByText('build/')).toBeInTheDocument();
    expect(within(listing).getByText('debug.log')).toBeInTheDocument();
    expect(within(listing).getAllByTitle('Ignored')).toHaveLength(2);
    expect(within(listing).queryByRole('checkbox')).not.toBeInTheDocument();
    expect(within(listing).queryByRole('button', { name: /expand build/i })).not.toBeInTheDocument();

    fireEvent.click(ignoredToggle());
    fireEvent.click(ignoredToggle());
    expect(mockGetGitStatus).toHaveBeenCalledTimes(2);
  });

  test('keeps thousands of ignored entries windowed and says honestly how many are not listed', async () => {
    const paths = Array.from({ length: 2000 }, (_, index) => `logs/run-${String(index).padStart(4, '0')}.log`);
    answerIgnoredWith({ paths, truncated: true, totalCount: 4500 });
    renderDialog();
    await screen.findByText('chapter-1.adoc');
    await waitFor(() => expect(ignoredToggle()).toHaveTextContent(`(${(4500).toLocaleString()})`));

    fireEvent.click(ignoredToggle());

    const listing = screen.getByRole('tree', { name: 'Ignored files' });
    expect(within(listing).getAllByTestId('file-list-row').length).toBeLessThan(40);
    expect(
      screen.getByText(`Showing the first ${(2000).toLocaleString()}; ${(2500).toLocaleString()} more are not listed.`),
    ).toBeInTheDocument();
    // The changes list keeps its place above the opened section.
    expect(screen.getByRole('tree', { name: 'Changes to commit' })).toBeInTheDocument();
  });

  test('shows ignored entries under their folders in the folder tree', async () => {
    localStorage.clear();
    answerIgnoredWith({ paths: ['docs/build/', 'docs/notes.log', 'node_modules/'], truncated: false, totalCount: 3 });
    renderDialog();
    await screen.findByText('chapter-1.adoc');
    fireEvent.click(screen.getByRole('button', { name: 'Folder tree' }));
    await waitFor(() => expect(ignoredToggle()).toHaveTextContent('(3)'));

    fireEvent.click(ignoredToggle());

    const listing = screen.getByRole('tree', { name: 'Ignored files' });
    expect(within(listing).getByRole('button', { name: 'Collapse docs' })).toBeInTheDocument();
    expect(within(listing).getByText('node_modules/')).toBeInTheDocument();
    localStorage.clear();
  });

  test('leaves the section out when nothing is ignored', async () => {
    answerIgnoredWith({ paths: [], truncated: false, totalCount: 0 });
    renderDialog();
    await screen.findByText('chapter-1.adoc');

    await waitFor(() => expect(screen.queryByRole('button', { name: /ignored files/i })).not.toBeInTheDocument());
  });

  test('reports a refused read without staying on loading, and retries on the next opening', async () => {
    mockGetGitStatus.mockImplementation(async (_projectId: string, options?: { includeIgnored?: boolean }) => {
      if (options?.includeIgnored) throw new ApiError(500, 'internal_error', 'boom');
      return STATUS_WITH_STAGED;
    });
    renderDialog();
    await screen.findByText('chapter-1.adoc');
    fireEvent.click(ignoredToggle());

    expect(await screen.findByText("Couldn't load the ignored files.")).toBeInTheDocument();
    expect(screen.queryByText(/loading ignored files/i)).not.toBeInTheDocument();

    answerIgnoredWith({ paths: ['x.log'], truncated: false, totalCount: 1 });
    fireEvent.click(ignoredToggle());
    fireEvent.click(ignoredToggle());
    expect(await screen.findByText('x.log')).toBeInTheDocument();
  });

  test('reports a read that never reaches the server without staying on loading', async () => {
    mockGetGitStatus.mockImplementation(async (_projectId: string, options?: { includeIgnored?: boolean }) => {
      if (options?.includeIgnored) throw new TypeError('Failed to fetch');
      return STATUS_WITH_STAGED;
    });
    renderDialog();
    await screen.findByText('chapter-1.adoc');
    fireEvent.click(ignoredToggle());

    expect(await screen.findByText("Couldn't load the ignored files.")).toBeInTheDocument();
    expect(screen.queryByText(/loading ignored files/i)).not.toBeInTheDocument();
  });

  test('drops an ignored listing that arrives after dismissal', async () => {
    const pending = deferred();
    mockGetGitStatus.mockImplementation((_projectId: string, options?: { includeIgnored?: boolean }) =>
      options?.includeIgnored ? pending.promise : Promise.resolve(STATUS_WITH_STAGED),
    );
    const { unmount } = renderDialog();
    await screen.findByText('chapter-1.adoc');
    fireEvent.click(ignoredToggle());
    expect(screen.getByText(/loading ignored files/i)).toBeInTheDocument();

    unmount();
    await act(async () => {
      pending.resolve({ ...STATUS_WITH_STAGED, ignored: { paths: ['late.log'], truncated: false, totalCount: 1 } });
    });

    expect(screen.queryByText('late.log')).not.toBeInTheDocument();
  });
});

describe('CommitDialog size', () => {
  test('is capped at the viewport height, with only the lists scrolling', async () => {
    renderDialog();
    await screen.findByText('chapter-1.adoc');

    expect(screen.getByRole('dialog').className).toMatch(/max-h-\[calc\(100dvh-2rem\)\]/);
    const list = screen.getByRole('tree', { name: 'Changes to commit' });
    expect(list).toHaveClass('overflow-y-auto');
    expect(list).not.toContainElement(screen.getByLabelText(/commit message/i));
  });

  test('never puts the changes or the ignored files inside a second scrolling box', async () => {
    mockGetGitStatus.mockResolvedValue({
      ...STATUS_WITH_STAGED,
      ignored: { paths: ['late.log'], truncated: false, totalCount: 1 },
    });
    renderDialog();
    await screen.findByText('chapter-1.adoc');
    fireEvent.click(ignoredToggle());
    expect(await screen.findByRole('tree', { name: 'Ignored files' })).toBeInTheDocument();

    expect(nestedScrollers(screen.getByRole('dialog'))).toEqual([]);
  });
});
