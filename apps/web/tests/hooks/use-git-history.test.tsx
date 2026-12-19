import { renderHook, act, waitFor } from '@testing-library/react';
import { useGitHistory } from '@/hooks/use-git-history';
import { getHistory } from '@/lib/api/git';
import { ApiError } from '@/lib/api/transport';
import type { CommitDto, GitHistoryPageDto } from '@asciidocollab/shared';

jest.mock('@/lib/api/git', () => ({ getHistory: jest.fn() }));

const mockGetHistory = getHistory as jest.MockedFunction<typeof getHistory>;

const COMMITS: CommitDto[] = [
  { hash: 'abc1234567', message: 'Initial commit', authorUserId: 'user1', authorName: 'Test Author', authoredAt: '2026-08-24T00:00:00.000Z' },
  { hash: 'def4567890', message: 'Fix typo', authorName: 'Test Author', authoredAt: '2026-08-23T00:00:00.000Z' },
];

describe('useGitHistory', () => {
  beforeEach(() => mockGetHistory.mockReset());

  it('loads the commit history for a connected project', async () => {
    mockGetHistory.mockResolvedValue({ commits: COMMITS, nextCursor: null });
    const { result } = renderHook(() => useGitHistory('proj1'));
    expect(result.current.loading).toBe(true);
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.commits).toEqual(COMMITS);
    expect(result.current.connected).toBe(true);
    expect(result.current.error).toBeNull();
    expect(mockGetHistory).toHaveBeenCalledWith('proj1', { path: undefined, limit: undefined });
  });

  it('passes path/limit options through to the client', async () => {
    mockGetHistory.mockResolvedValue({ commits: [], nextCursor: null });
    renderHook(() => useGitHistory('proj1', { path: 'a.adoc', limit: 10 }));
    await waitFor(() => expect(mockGetHistory).toHaveBeenCalledWith('proj1', { path: 'a.adoc', limit: 10 }));
  });

  it('resolves to not-connected (not an error) when the project has no connected git repo (404)', async () => {
    mockGetHistory.mockRejectedValue(new ApiError(404, 'NOT_FOUND', 'Project is not connected to a git repository'));
    const { result } = renderHook(() => useGitHistory('proj1'));
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.commits).toEqual([]);
    expect(result.current.connected).toBe(false);
    expect(result.current.error).toBeNull();
  });

  it('surfaces a genuinely unexpected failure as an error, not connected', async () => {
    mockGetHistory.mockRejectedValue(new ApiError(500, 'INTERNAL_ERROR', 'boom'));
    const { result } = renderHook(() => useGitHistory('proj1'));
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.commits).toEqual([]);
    expect(result.current.connected).toBe(false);
    expect(result.current.error).not.toBeNull();
  });

  it('treats a non-ApiError failure the same as an unexpected error', async () => {
    mockGetHistory.mockRejectedValue(new Error('network down'));
    const { result } = renderHook(() => useGitHistory('proj1'));
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.commits).toEqual([]);
    expect(result.current.connected).toBe(false);
    expect(result.current.error).not.toBeNull();
  });

  it('exposes a refetch callback that reloads the history', async () => {
    mockGetHistory.mockResolvedValue({ commits: COMMITS, nextCursor: null });
    const { result } = renderHook(() => useGitHistory('proj1'));
    await waitFor(() => expect(result.current.loading).toBe(false));

    const updated: CommitDto[] = [...COMMITS, { hash: 'ffffff0000', message: 'Another commit', authorName: 'Test Author', authoredAt: '2026-08-25T00:00:00.000Z' }];
    mockGetHistory.mockResolvedValue({ commits: updated, nextCursor: null });
    await act(async () => {
      await result.current.refetch();
    });
    expect(result.current.commits).toEqual(updated);
    expect(mockGetHistory).toHaveBeenCalledTimes(2);
  });

  it('does not let a slower older refetch overwrite a newer one that resolves first', async () => {
    let resolveFirst!: (value: GitHistoryPageDto) => void;
    let resolveSecond!: (value: GitHistoryPageDto) => void;
    mockGetHistory.mockResolvedValueOnce({ commits: COMMITS, nextCursor: null });
    const { result } = renderHook(() => useGitHistory('proj1'));
    await waitFor(() => expect(result.current.loading).toBe(false));

    mockGetHistory.mockReturnValueOnce(
      new Promise((resolveFunction) => {
        resolveFirst = resolveFunction;
      }),
    );
    mockGetHistory.mockReturnValueOnce(
      new Promise((resolveFunction) => {
        resolveSecond = resolveFunction;
      }),
    );

    let firstRefetch!: Promise<void>;
    let secondRefetch!: Promise<void>;
    act(() => {
      firstRefetch = result.current.refetch();
      secondRefetch = result.current.refetch();
    });

    const newerCommits: CommitDto[] = [{ hash: 'newer000001', message: 'Newer commit', authorName: 'Test Author', authoredAt: '2026-08-26T00:00:00.000Z' }];
    const olderCommits: CommitDto[] = [{ hash: 'older000001', message: 'Stale commit', authorName: 'Test Author', authoredAt: '2026-08-22T00:00:00.000Z' }];

    // The newer (second) request resolves before the older (first) one.
    await act(async () => {
      resolveSecond({ commits: newerCommits, nextCursor: null });
      await secondRefetch;
    });
    expect(result.current.commits).toEqual(newerCommits);

    // The older, slower request resolving afterward must not overwrite the newer result.
    await act(async () => {
      resolveFirst({ commits: olderCommits, nextCursor: null });
      await firstRefetch;
    });
    expect(result.current.commits).toEqual(newerCommits);
  });

  it('ignores a resolved load after unmount (no state update)', async () => {
    let resolve!: (value: GitHistoryPageDto) => void;
    mockGetHistory.mockReturnValue(
      new Promise((resolveFunction) => {
        resolve = resolveFunction;
      }),
    );
    const { unmount } = renderHook(() => useGitHistory('proj1'));
    unmount();
    await act(async () => {
      resolve({ commits: COMMITS, nextCursor: null });
    });
    expect(mockGetHistory).toHaveBeenCalled();
  });
});

/** A page of `count` commits whose hashes are numbered from `start`. */
function commitPage(start: number, count: number): CommitDto[] {
  return Array.from({ length: count }, (_unused, index) => ({
    hash: `${String(start + index).padStart(10, '0')}`,
    message: `Commit ${start + index}`,
    authorName: 'Test Author',
    authoredAt: '2026-08-20T00:00:00.000Z',
  }));
}

const CURSOR_ONE = `${'a'.repeat(40)}.2`;
const CURSOR_TWO = `${'a'.repeat(40)}.4`;

describe('useGitHistory paging', () => {
  beforeEach(() => mockGetHistory.mockReset());

  it('loads only the first page up front and reports that more follow', async () => {
    mockGetHistory.mockResolvedValueOnce({ commits: commitPage(0, 2), nextCursor: CURSOR_ONE });
    const { result } = renderHook(() => useGitHistory('proj1'));

    await waitFor(() => expect(result.current.loading).toBe(false));

    expect(result.current.commits).toHaveLength(2);
    expect(result.current.hasMore).toBe(true);
    expect(mockGetHistory).toHaveBeenCalledTimes(1);
  });

  it('appends each further page by following the cursor, until the last page', async () => {
    mockGetHistory
      .mockResolvedValueOnce({ commits: commitPage(0, 2), nextCursor: CURSOR_ONE })
      .mockResolvedValueOnce({ commits: commitPage(2, 2), nextCursor: CURSOR_TWO })
      .mockResolvedValueOnce({ commits: commitPage(4, 1), nextCursor: null });
    const { result } = renderHook(() => useGitHistory('proj1', { path: 'a.adoc', limit: 2 }));
    await waitFor(() => expect(result.current.loading).toBe(false));

    await act(async () => {
      await result.current.loadMore();
    });
    await act(async () => {
      await result.current.loadMore();
    });

    expect(result.current.commits.map((commit) => commit.message)).toEqual([
      'Commit 0', 'Commit 1', 'Commit 2', 'Commit 3', 'Commit 4',
    ]);
    expect(result.current.hasMore).toBe(false);
    expect(mockGetHistory).toHaveBeenNthCalledWith(2, 'proj1', expect.objectContaining({ path: 'a.adoc', limit: 2, cursor: CURSOR_ONE }));
    expect(mockGetHistory).toHaveBeenNthCalledWith(3, 'proj1', expect.objectContaining({ cursor: CURSOR_TWO }));
  });

  it('does nothing when there is no further page', async () => {
    mockGetHistory.mockResolvedValueOnce({ commits: commitPage(0, 2), nextCursor: null });
    const { result } = renderHook(() => useGitHistory('proj1'));
    await waitFor(() => expect(result.current.loading).toBe(false));

    await act(async () => {
      await result.current.loadMore();
    });

    expect(mockGetHistory).toHaveBeenCalledTimes(1);
  });

  it('fetches a page once even when asked twice before it resolves', async () => {
    mockGetHistory.mockResolvedValueOnce({ commits: commitPage(0, 2), nextCursor: CURSOR_ONE });
    const { result } = renderHook(() => useGitHistory('proj1'));
    await waitFor(() => expect(result.current.loading).toBe(false));

    let resolvePage!: (value: GitHistoryPageDto) => void;
    mockGetHistory.mockReturnValueOnce(new Promise((resolveFunction) => {
      resolvePage = resolveFunction;
    }));
    let first!: Promise<void>;
    let second!: Promise<void>;
    act(() => {
      first = result.current.loadMore();
      second = result.current.loadMore();
    });
    expect(result.current.loadingMore).toBe(true);
    await act(async () => {
      resolvePage({ commits: commitPage(2, 1), nextCursor: null });
      await Promise.all([first, second]);
    });

    expect(mockGetHistory).toHaveBeenCalledTimes(2);
    expect(result.current.commits).toHaveLength(3);
    expect(result.current.loadingMore).toBe(false);
  });

  it('keeps the loaded commits and reports an HTTP failure of a further page, which a retry recovers', async () => {
    mockGetHistory
      .mockResolvedValueOnce({ commits: commitPage(0, 2), nextCursor: CURSOR_ONE })
      .mockRejectedValueOnce(new ApiError(500, 'INTERNAL_ERROR', 'boom'))
      .mockResolvedValueOnce({ commits: commitPage(2, 1), nextCursor: null });
    const { result } = renderHook(() => useGitHistory('proj1'));
    await waitFor(() => expect(result.current.loading).toBe(false));

    await act(async () => {
      await result.current.loadMore();
    });

    expect(result.current.loadMoreError).not.toBeNull();
    expect(result.current.loadingMore).toBe(false);
    expect(result.current.commits).toHaveLength(2);
    expect(result.current.hasMore).toBe(true);
    expect(result.current.error).toBeNull();

    await act(async () => {
      await result.current.loadMore();
    });

    expect(result.current.loadMoreError).toBeNull();
    expect(result.current.commits).toHaveLength(3);
    expect(mockGetHistory).toHaveBeenLastCalledWith('proj1', expect.objectContaining({ cursor: CURSOR_ONE }));
  });

  it('reports a network failure of a further page without getting stuck loading', async () => {
    mockGetHistory
      .mockResolvedValueOnce({ commits: commitPage(0, 2), nextCursor: CURSOR_ONE })
      .mockRejectedValueOnce(new Error('network down'));
    const { result } = renderHook(() => useGitHistory('proj1'));
    await waitFor(() => expect(result.current.loading).toBe(false));

    await act(async () => {
      await result.current.loadMore();
    });

    expect(result.current.loadMoreError).toBe('Failed to load more commits.');
    expect(result.current.loadingMore).toBe(false);
  });

  it('drops a further page that resolves after a refetch restarted the list', async () => {
    mockGetHistory.mockResolvedValueOnce({ commits: commitPage(0, 2), nextCursor: CURSOR_ONE });
    const { result } = renderHook(() => useGitHistory('proj1'));
    await waitFor(() => expect(result.current.loading).toBe(false));

    let resolveStale!: (value: GitHistoryPageDto) => void;
    mockGetHistory.mockReturnValueOnce(new Promise((resolveFunction) => {
      resolveStale = resolveFunction;
    }));
    let stale!: Promise<void>;
    act(() => {
      stale = result.current.loadMore();
    });
    mockGetHistory.mockResolvedValueOnce({ commits: commitPage(10, 1), nextCursor: null });
    await act(async () => {
      await result.current.refetch();
    });
    await act(async () => {
      resolveStale({ commits: commitPage(2, 2), nextCursor: CURSOR_TWO });
      await stale;
    });

    expect(result.current.commits.map((commit) => commit.message)).toEqual(['Commit 10']);
    expect(result.current.hasMore).toBe(false);
  });

  it('sends trimmed message/author filters and restarts from the first page when they change', async () => {
    mockGetHistory.mockResolvedValue({ commits: [], nextCursor: null });
    const { rerender } = renderHook(
      ({ message }: { message: string }) => useGitHistory('proj1', { message, author: '  ' }),
      { initialProps: { message: '' } },
    );
    await waitFor(() => expect(mockGetHistory).toHaveBeenCalledTimes(1));
    // toEqual treats an undefined property as absent: no filter and no cursor were sent.
    expect(mockGetHistory.mock.calls[0][1]).toEqual({});

    rerender({ message: '  typo ' });

    await waitFor(() => expect(mockGetHistory).toHaveBeenCalledTimes(2));
    expect(mockGetHistory.mock.calls[1][1]).toEqual({ message: 'typo' });
  });
});
