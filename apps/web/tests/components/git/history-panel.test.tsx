import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { COMMIT_ROW_HEIGHT, COMMIT_ROW_OVERSCAN, HistoryPanel, visibleRowRange } from '@/components/git/history-panel';
import { ApiError } from '@/lib/api/transport';
import type { CommitDto } from '@asciidocollab/shared';
import { nestedScrollers } from '../../helpers/scrolling';
import { pickOption } from '../../helpers/select';

/** Placeholder for a deferred handle before its promise executor assigns the real one. */
const noop = () => undefined;

const mockGetHistory = jest.fn();
const mockListMembers = jest.fn();

jest.mock('@/lib/api/git', () => ({
  ...jest.requireActual('@/lib/api/git'),
  getHistory: (...parameters: unknown[]) => mockGetHistory(...parameters),
}));

jest.mock('@/lib/api/members', () => ({
  membersApi: { list: (...parameters: unknown[]) => mockListMembers(...parameters) },
}));

jest.mock('@/components/avatar', () => ({
  Avatar: ({ displayName }: { displayName: string }) =>
    require('react').createElement('span', { 'data-testid': 'avatar', 'aria-label': displayName }),
}));

const COMMITS: CommitDto[] = [
  {
    hash: 'abc1234567890',
    message: 'Fix the intro section',
    authorUserId: 'user1',
    authorName: 'alice',
    authoredAt: '2026-08-20T00:00:00.000Z',
  },
  {
    hash: 'def4567890123',
    message: 'Imported from legacy history',
    authorName: 'Omar Reviewer',
    authoredAt: '2026-08-19T00:00:00.000Z',
  },
];

/** A commit git recorded with no author name at all. */
const NAMELESS_COMMIT: CommitDto = {
  hash: '0123456789abc',
  message: 'Commit with no recorded author',
  authorName: '',
  authoredAt: '2026-08-18T00:00:00.000Z',
};

function renderPanel(overrides: Partial<{ onSelectCommit: (commit: CommitDto) => void }> = {}) {
  const onOpenChange = jest.fn();
  const view = render(
    <HistoryPanel
      projectId="proj1"
      open
      onOpenChange={onOpenChange}
      onSelectCommit={overrides.onSelectCommit}
    />,
  );
  return { onOpenChange, unmount: view.unmount };
}

beforeEach(() => {
  jest.clearAllMocks();
  mockListMembers.mockResolvedValue({
    data: { members: [{ userId: 'user1', displayName: 'Alice Smith', email: 'alice@example.com', role: 'editor', joinedAt: '2026-01-01T00:00:00.000Z' }] },
  });
});

describe('HistoryPanel rendering', () => {
  test('renders a real Dialog.Description', () => {
    mockGetHistory.mockReturnValue(new Promise(() => undefined));
    renderPanel();
    const dialog = screen.getByRole('dialog');
    const describedById = dialog.getAttribute('aria-describedby');
    expect(describedById).toBeTruthy();
    expect(document.querySelector(`#${describedById}`)).toHaveTextContent(/commits/i);
  });

  test('shows a loading state while the history loads', () => {
    mockGetHistory.mockReturnValue(new Promise(() => undefined));
    renderPanel();
    expect(screen.getByText('Loading commit history…')).toBeInTheDocument();
  });

  test('renders each commit row with its short hash, message, date, and known author', async () => {
    mockGetHistory.mockResolvedValue({ commits: COMMITS });
    renderPanel();

    expect(await screen.findByText('Fix the intro section')).toBeInTheDocument();
    expect(screen.getByText('abc1234')).toBeInTheDocument();
    await waitFor(() => expect(screen.getByLabelText('Alice Smith')).toBeInTheDocument());
  });

  test('scrolls only the commits, in a list no taller than its rows', async () => {
    mockGetHistory.mockResolvedValue({ commits: COMMITS });
    renderPanel();

    await screen.findByText('Fix the intro section');
    expect(nestedScrollers(screen.getByRole('dialog'))).toEqual([]);
    // A fixed height would draw a large empty box under a short history.
    const classes = screen.getByTestId('commit-history-viewport').className.split(' ');
    expect(classes.filter((name) => name.startsWith('h-'))).toEqual([]);
  });

  test('names a commit whose author is no member by the author name git recorded', async () => {
    mockGetHistory.mockResolvedValue({ commits: COMMITS });
    renderPanel();

    expect(await screen.findByText('Imported from legacy history')).toBeInTheDocument();
    expect(screen.getByText('Omar Reviewer')).toBeInTheDocument();
    expect(screen.queryByText('Unknown author')).not.toBeInTheDocument();
  });

  test('says "Unknown author" only when git recorded no author name either', async () => {
    mockGetHistory.mockResolvedValue({ commits: [NAMELESS_COMMIT] });
    renderPanel();

    expect(await screen.findByText('Commit with no recorded author')).toBeInTheDocument();
    expect(screen.getByText('Unknown author')).toBeInTheDocument();
  });

  test('shows an empty state when the repository has no commits', async () => {
    mockGetHistory.mockResolvedValue({ commits: [] });
    renderPanel();

    expect(await screen.findByText('No commits yet.')).toBeInTheDocument();
  });

  test('shows an error state for a genuine load failure', async () => {
    mockGetHistory.mockRejectedValue(new Error('network down'));
    renderPanel();

    expect(await screen.findByRole('alert')).toHaveTextContent('Failed to load git history.');
  });
});

describe('HistoryPanel commit selection', () => {
  test('activating a commit row fires onSelectCommit with that commit', async () => {
    mockGetHistory.mockResolvedValue({ commits: COMMITS });
    const onSelectCommit = jest.fn();
    renderPanel({ onSelectCommit });

    const row = await screen.findByText('Fix the intro section');
    fireEvent.click(row);

    expect(onSelectCommit).toHaveBeenCalledWith(COMMITS[0]);
  });

  test('rows render without error when onSelectCommit is not provided', async () => {
    mockGetHistory.mockResolvedValue({ commits: COMMITS });
    renderPanel();

    const row = await screen.findByText('Fix the intro section');
    expect(() => fireEvent.click(row)).not.toThrow();
  });
});

describe('HistoryPanel scoping and closed state', () => {
  test('requests nothing while closed', () => {
    mockGetHistory.mockResolvedValue({ commits: [] });
    render(<HistoryPanel projectId="proj1" open={false} onOpenChange={jest.fn()} />);

    expect(mockListMembers).not.toHaveBeenCalled();
  });

  test('describes the history as scoped to one file when a path is given', async () => {
    mockGetHistory.mockResolvedValue({ commits: COMMITS });
    render(<HistoryPanel projectId="proj1" open path="docs/intro.adoc" limit={10} onOpenChange={jest.fn()} />);

    expect(await screen.findByText('Commits touching docs/intro.adoc, most recent first.')).toBeInTheDocument();
    expect(mockGetHistory).toHaveBeenCalledWith('proj1', { path: 'docs/intro.adoc', limit: 10 });
  });

  test('reports a project with no connected repository without showing an error', async () => {
    mockGetHistory.mockRejectedValue(new ApiError(404, 'repository_not_connected', 'nope'));
    renderPanel();

    expect(await screen.findByText('This project has no connected repository.')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.queryByText('Loading commit history…')).not.toBeInTheDocument();
  });
});

describe('HistoryPanel author lookup resilience', () => {
  test('falls back to the recorded author names when the member lookup fails', async () => {
    mockGetHistory.mockResolvedValue({ commits: COMMITS });
    mockListMembers.mockRejectedValue(new Error('network down'));
    renderPanel();

    expect(await screen.findByText('Fix the intro section')).toBeInTheDocument();
    await waitFor(() => expect(mockListMembers).toHaveBeenCalled());
    expect(screen.getByText('alice')).toBeInTheDocument();
    expect(screen.getByText('Omar Reviewer')).toBeInTheDocument();
    expect(screen.queryByLabelText('Alice Smith')).not.toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  test('does not apply a member lookup that resolves after unmounting', async () => {
    mockGetHistory.mockResolvedValue({ commits: COMMITS });
    let settle: (value: unknown) => void = noop;
    mockListMembers.mockReturnValue(
      new Promise((resolve) => {
        settle = resolve;
      }),
    );
    const { unmount } = renderPanel();
    expect(await screen.findByText('Fix the intro section')).toBeInTheDocument();

    unmount();
    await act(async () => {
      settle({ data: { members: [{ userId: 'user1', displayName: 'Alice Smith' }] } });
    });

    expect(screen.queryByLabelText('Alice Smith')).not.toBeInTheDocument();
  });
});

describe('HistoryPanel dismissal', () => {
  test('asks to close when the Close button is pressed', async () => {
    mockGetHistory.mockResolvedValue({ commits: [] });
    const { onOpenChange } = renderPanel();
    await screen.findByText('No commits yet.');

    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  test('stays open when Escape is pressed or a pointer goes down outside it', async () => {
    mockGetHistory.mockResolvedValue({ commits: [] });
    const { onOpenChange } = renderPanel();
    await screen.findByText('No commits yet.');

    fireEvent.keyDown(document.body, { key: 'Escape' });
    fireEvent.pointerDown(document.body, { button: 0, ctrlKey: false });

    expect(screen.getByText('No commits yet.')).toBeInTheDocument();
    expect(onOpenChange).not.toHaveBeenCalled();
  });
});

/** `count` commits numbered from `start`, newest first, each with a distinct hash. */
function numberedCommits(start: number, count: number): CommitDto[] {
  return Array.from({ length: count }, (_unused, index) => ({
    hash: `${(start + index).toString(16).padStart(40, '0')}`,
    message: `Commit ${start + index}`,
    authorName: 'Test Author',
    authoredAt: '2026-08-20T00:00:00.000Z',
  }));
}

const NEXT_CURSOR = `${'a'.repeat(40)}.50`;

/** The commit rows currently mounted in the list (the filter's own `<option>`s excluded). */
function commitRows(): HTMLElement[] {
  return within(screen.getByRole('listbox', { name: 'Commits' })).getAllByRole('option');
}

/** The row the list's `aria-activedescendant` points at, or null. */
function activeRowOf(list: HTMLElement): Element | null {
  return list.querySelector(`[id="${list.getAttribute('aria-activedescendant') ?? ''}"]`);
}

/** Scrolls the virtualised list viewport to `rowIndex`'s offset. */
function scrollToRow(rowIndex: number): void {
  const viewport = screen.getByTestId('commit-history-viewport');
  viewport.scrollTop = rowIndex * COMMIT_ROW_HEIGHT;
  fireEvent.scroll(viewport);
}

describe('HistoryPanel virtualised list', () => {
  test('mounts only a window of rows, not every loaded commit', async () => {
    mockGetHistory.mockResolvedValue({ commits: numberedCommits(0, 1000), nextCursor: null });
    renderPanel();

    expect(await screen.findByText('Commit 0')).toBeInTheDocument();
    // The 480 px fallback viewport holds 8 rows; overscan adds more below only (none above row 0).
    expect(commitRows()).toHaveLength(480 / COMMIT_ROW_HEIGHT + COMMIT_ROW_OVERSCAN);
    expect(screen.queryByText('Commit 999')).not.toBeInTheDocument();
    expect(screen.getByRole('listbox', { name: 'Commits' })).toHaveStyle({ height: `${1000 * COMMIT_ROW_HEIGHT}px` });
  });

  test('scrolling swaps the mounted window to the rows in view', async () => {
    mockGetHistory.mockResolvedValue({ commits: numberedCommits(0, 1000), nextCursor: null });
    renderPanel();
    await screen.findByText('Commit 0');

    act(() => scrollToRow(600));

    expect(screen.getByText('Commit 600')).toBeInTheDocument();
    expect(screen.queryByText('Commit 0')).not.toBeInTheDocument();
    expect(commitRows().map((row) => row.getAttribute('aria-posinset'))).toEqual(
      Array.from({ length: 20 }, (_unused, index) => String(595 + index)),
    );
  });

  test('a big scroll jump mounts the rows for the new offset before the browser can paint the empty list', async () => {
    mockGetHistory.mockResolvedValue({ commits: numberedCommits(0, 1000), nextCursor: null });
    renderPanel();
    await screen.findByText('Commit 0');
    const viewport = screen.getByTestId('commit-history-viewport');

    // A real browser, not a test's act(): the scroll event is dispatched as the browser dispatches it,
    // and nothing is flushed afterwards. A paint can follow the handler at once, so the rows for the
    // new offset must already be in the DOM when the event returns.
    const actEnvironment: unknown = Reflect.get(globalThis, 'IS_REACT_ACT_ENVIRONMENT');
    Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', false);
    try {
      viewport.scrollTop = 700 * COMMIT_ROW_HEIGHT;
      viewport.dispatchEvent(new Event('scroll', { bubbles: true }));

      expect(screen.getByText('Commit 700')).toBeInTheDocument();
      expect(screen.queryByText('Commit 0')).not.toBeInTheDocument();
    } finally {
      Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', actEnvironment);
    }
  });

  test('computes the mounted range from the scroll offset, clamped to the list', () => {
    expect(visibleRowRange(0, 480, 1000)).toEqual({ start: 0, end: 8 + COMMIT_ROW_OVERSCAN });
    expect(visibleRowRange(600 * COMMIT_ROW_HEIGHT, 480, 1000)).toEqual({
      start: 600 - COMMIT_ROW_OVERSCAN,
      end: 608 + COMMIT_ROW_OVERSCAN,
    });
    expect(visibleRowRange(0, 480, 3)).toEqual({ start: 0, end: 3 });
  });
});

describe('HistoryPanel infinite scroll', () => {
  test('requests nothing beyond the first page until the user scrolls near its end', async () => {
    mockGetHistory.mockResolvedValueOnce({ commits: numberedCommits(0, 50), nextCursor: NEXT_CURSOR });
    renderPanel();
    await screen.findByText('Commit 0');

    expect(mockGetHistory).toHaveBeenCalledTimes(1);
  });

  test('fetches the next page with the cursor when scrolled near the end, and appends it', async () => {
    mockGetHistory
      .mockResolvedValueOnce({ commits: numberedCommits(0, 50), nextCursor: NEXT_CURSOR })
      .mockResolvedValueOnce({ commits: numberedCommits(50, 50), nextCursor: null });
    renderPanel();
    await screen.findByText('Commit 0');

    act(() => scrollToRow(42));

    await waitFor(() => expect(mockGetHistory).toHaveBeenCalledTimes(2));
    expect(mockGetHistory).toHaveBeenLastCalledWith('proj1', expect.objectContaining({ cursor: NEXT_CURSOR }));
    act(() => scrollToRow(92));
    expect(await screen.findByText('Commit 99')).toBeInTheDocument();
    expect(mockGetHistory).toHaveBeenCalledTimes(2);
  });

  test('shows a loading row at the end of the list while the next page loads', async () => {
    mockGetHistory
      .mockResolvedValueOnce({ commits: numberedCommits(0, 50), nextCursor: NEXT_CURSOR })
      .mockReturnValueOnce(new Promise(() => undefined));
    renderPanel();
    await screen.findByText('Commit 0');

    act(() => scrollToRow(42));

    expect(await screen.findByRole('status')).toHaveTextContent('Loading more commits…');
    expect(screen.getByText('Commit 42')).toBeInTheDocument();
  });

  test('shows a retry row when the next page fails with an HTTP error, and retrying loads it', async () => {
    mockGetHistory
      .mockResolvedValueOnce({ commits: numberedCommits(0, 50), nextCursor: NEXT_CURSOR })
      .mockRejectedValueOnce(new ApiError(500, 'INTERNAL_ERROR', 'boom'))
      .mockResolvedValueOnce({ commits: numberedCommits(50, 5), nextCursor: null });
    renderPanel();
    await screen.findByText('Commit 0');

    act(() => scrollToRow(42));

    expect(await screen.findByRole('alert')).toHaveTextContent('Failed to load more commits.');
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    expect(screen.getByText('Commit 42')).toBeInTheDocument();
    expect(mockGetHistory).toHaveBeenCalledTimes(2);

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));

    await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument());
    act(() => scrollToRow(50));
    expect(await screen.findByText('Commit 54')).toBeInTheDocument();
    expect(mockGetHistory).toHaveBeenCalledTimes(3);
  });

  test('shows a retry row when the next page fails with a network error, without retrying on its own', async () => {
    mockGetHistory
      .mockResolvedValueOnce({ commits: numberedCommits(0, 50), nextCursor: NEXT_CURSOR })
      .mockRejectedValueOnce(new Error('network down'));
    renderPanel();
    await screen.findByText('Commit 0');

    act(() => scrollToRow(42));
    expect(await screen.findByRole('alert')).toHaveTextContent('Failed to load more commits.');
    act(() => scrollToRow(44));

    expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument();
    expect(mockGetHistory).toHaveBeenCalledTimes(2);
  });

  test('shows an error state when the first page fails with an HTTP error', async () => {
    mockGetHistory.mockRejectedValue(new ApiError(500, 'INTERNAL_ERROR', 'boom'));
    renderPanel();

    expect(await screen.findByRole('alert')).toHaveTextContent('Failed to load git history.');
    expect(screen.queryByText('Loading commit history…')).not.toBeInTheDocument();
  });
});

describe('HistoryPanel keyboard navigation and selection', () => {
  test('arrow keys move the active row and Enter opens it, marking it selected', async () => {
    mockGetHistory.mockResolvedValue({ commits: numberedCommits(0, 100), nextCursor: null });
    const onSelectCommit = jest.fn();
    renderPanel({ onSelectCommit });
    const list = await screen.findByRole('listbox', { name: 'Commits' });
    list.focus();

    fireEvent.keyDown(list, { key: 'ArrowDown' });
    fireEvent.keyDown(list, { key: 'ArrowDown' });
    fireEvent.keyDown(list, { key: 'ArrowUp' });
    fireEvent.keyDown(list, { key: 'ArrowDown' });
    fireEvent.keyDown(list, { key: 'Enter' });

    const activeRow = activeRowOf(list);
    expect(activeRow).toHaveTextContent('Commit 2');
    expect(onSelectCommit).toHaveBeenCalledWith(expect.objectContaining({ message: 'Commit 2' }));
    expect(activeRow).toHaveAttribute('aria-selected', 'true');
    expect(document.activeElement).toBe(list);
  });

  test('End jumps to the last loaded row and keeps it mounted and in view', async () => {
    mockGetHistory.mockResolvedValue({ commits: numberedCommits(0, 300), nextCursor: null });
    renderPanel();
    const list = await screen.findByRole('listbox', { name: 'Commits' });

    fireEvent.keyDown(list, { key: 'End' });

    const activeRow = activeRowOf(list);
    expect(activeRow).toHaveTextContent('Commit 299');
    expect(screen.getByTestId('commit-history-viewport').scrollTop).toBe(300 * COMMIT_ROW_HEIGHT - 480);

    fireEvent.keyDown(list, { key: 'Home' });
    expect(activeRowOf(list)).toHaveTextContent('Commit 0');
  });

  test('PageDown moves the active row by about one viewport', async () => {
    mockGetHistory.mockResolvedValue({ commits: numberedCommits(0, 300), nextCursor: null });
    renderPanel();
    const list = await screen.findByRole('listbox', { name: 'Commits' });

    fireEvent.keyDown(list, { key: 'PageDown' });

    expect(activeRowOf(list)).toHaveTextContent('Commit 7');
  });

  test('clicking a row makes it the active, selected row', async () => {
    mockGetHistory.mockResolvedValue({ commits: numberedCommits(0, 10), nextCursor: null });
    renderPanel();
    const list = await screen.findByRole('listbox', { name: 'Commits' });

    fireEvent.click(screen.getByText('Commit 4'));

    const activeRow = activeRowOf(list);
    expect(activeRow).toHaveTextContent('Commit 4');
    expect(activeRow).toHaveAttribute('aria-selected', 'true');
  });
});

describe('HistoryPanel filter', () => {
  test('narrows by message after typing pauses, restarting from the first page', async () => {
    mockGetHistory.mockResolvedValue({ commits: numberedCommits(0, 3), nextCursor: null });
    renderPanel();
    await screen.findByText('Commit 0');

    fireEvent.change(screen.getByRole('searchbox', { name: 'Filter commits' }), { target: { value: 'typo' } });

    await waitFor(() => expect(mockGetHistory).toHaveBeenLastCalledWith('proj1', expect.objectContaining({ message: 'typo' })));
    expect(mockGetHistory.mock.lastCall?.[1]).not.toHaveProperty('cursor');
  });

  test('narrows by author when the author field is chosen', async () => {
    mockGetHistory.mockResolvedValue({ commits: numberedCommits(0, 3), nextCursor: null });
    renderPanel();
    await screen.findByText('Commit 0');

    pickOption(screen.getByRole('combobox', { name: 'Filter by' }), 'Author');
    fireEvent.change(screen.getByRole('searchbox', { name: 'Filter commits' }), { target: { value: 'alice' } });

    await waitFor(() => expect(mockGetHistory).toHaveBeenLastCalledWith('proj1', expect.objectContaining({ author: 'alice' })));
    expect(mockGetHistory.mock.lastCall?.[1]).toEqual({ author: 'alice' });
  });

  test('says no commit matches instead of "No commits yet" when a filter is active', async () => {
    mockGetHistory.mockResolvedValueOnce({ commits: numberedCommits(0, 3), nextCursor: null });
    mockGetHistory.mockResolvedValue({ commits: [], nextCursor: null });
    renderPanel();
    await screen.findByText('Commit 0');

    fireEvent.change(screen.getByRole('searchbox', { name: 'Filter commits' }), { target: { value: 'nothing' } });

    expect(await screen.findByText('No commits match this filter.')).toBeInTheDocument();
  });
});
