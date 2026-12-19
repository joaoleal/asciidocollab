import { renderHook, act, waitFor } from '@testing-library/react';
import { useGitTreeStatus } from '@/hooks/use-git-tree-status';
import { getGitTreeStatus } from '@/lib/api/git';
import { ApiError } from '@/lib/api/transport';
import type { FileGitStatus } from '@asciidocollab/shared';

jest.mock('@/lib/api/git', () => ({ getGitTreeStatus: jest.fn() }));

const mockGetGitTreeStatus = getGitTreeStatus as jest.MockedFunction<typeof getGitTreeStatus>;

describe('useGitTreeStatus', () => {
  beforeEach(() => mockGetGitTreeStatus.mockReset());

  it('loads the status map for the project', async () => {
    mockGetGitTreeStatus.mockResolvedValue({
      statusByFileNodeId: { 'file-1': 'modified', 'file-2': 'added' },
    });
    const { result } = renderHook(() => useGitTreeStatus('proj1'));
    expect(result.current.loading).toBe(true);
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.statusByFileNodeId).toEqual({ 'file-1': 'modified', 'file-2': 'added' });
    expect(result.current.error).toBeNull();
    expect(mockGetGitTreeStatus).toHaveBeenCalledWith('proj1');
  });

  it('resolves to an empty map (not an error) when the project has no connected git repo (404)', async () => {
    mockGetGitTreeStatus.mockRejectedValue(new ApiError(404, 'NOT_FOUND', 'Project is not connected to a git repository'));
    const { result } = renderHook(() => useGitTreeStatus('proj1'));
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.statusByFileNodeId).toEqual({});
    expect(result.current.error).toBeNull();
  });

  it('surfaces a genuinely unexpected failure as an error, with an empty map', async () => {
    mockGetGitTreeStatus.mockRejectedValue(new ApiError(500, 'INTERNAL_ERROR', 'boom'));
    const { result } = renderHook(() => useGitTreeStatus('proj1'));
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.statusByFileNodeId).toEqual({});
    expect(result.current.error).not.toBeNull();
  });

  it('treats a non-ApiError failure the same as an unexpected error', async () => {
    mockGetGitTreeStatus.mockRejectedValue(new Error('network down'));
    const { result } = renderHook(() => useGitTreeStatus('proj1'));
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.statusByFileNodeId).toEqual({});
    expect(result.current.error).not.toBeNull();
  });

  it('exposes a refetch callback that reloads the status map', async () => {
    mockGetGitTreeStatus.mockResolvedValue({ statusByFileNodeId: { 'file-1': 'modified' } });
    const { result } = renderHook(() => useGitTreeStatus('proj1'));
    await waitFor(() => expect(result.current.loading).toBe(false));

    mockGetGitTreeStatus.mockResolvedValue({ statusByFileNodeId: { 'file-1': 'added' } });
    await act(async () => {
      await result.current.refetch();
    });
    expect(result.current.statusByFileNodeId).toEqual({ 'file-1': 'added' });
    expect(mockGetGitTreeStatus).toHaveBeenCalledTimes(2);
  });

  it('keeps the last known badges when a background refetch fails transiently', async () => {
    mockGetGitTreeStatus.mockResolvedValue({ statusByFileNodeId: { 'file-1': 'modified' } });
    const { result } = renderHook(() => useGitTreeStatus('proj1'));
    await waitFor(() => expect(result.current.loading).toBe(false));

    mockGetGitTreeStatus.mockRejectedValue(new Error('network down'));
    await act(async () => {
      await result.current.refetch();
    });

    // Refreshes now run on their own while people edit; one failed read must not wipe every badge.
    expect(result.current.statusByFileNodeId).toEqual({ 'file-1': 'modified' });
    expect(result.current.error).not.toBeNull();
  });

  it('does not let a slower older refetch overwrite a newer one that resolves first', async () => {
    let resolveFirst!: (value: { statusByFileNodeId: Record<string, FileGitStatus> }) => void;
    let resolveSecond!: (value: { statusByFileNodeId: Record<string, FileGitStatus> }) => void;
    mockGetGitTreeStatus.mockResolvedValueOnce({ statusByFileNodeId: { 'file-1': 'modified' } });
    const { result } = renderHook(() => useGitTreeStatus('proj1'));
    await waitFor(() => expect(result.current.loading).toBe(false));

    mockGetGitTreeStatus.mockReturnValueOnce(
      new Promise((resolveFunction) => {
        resolveFirst = resolveFunction;
      }),
    );
    mockGetGitTreeStatus.mockReturnValueOnce(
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

    // The newer (second) request resolves before the older (first) one.
    await act(async () => {
      resolveSecond({ statusByFileNodeId: { 'file-1': 'added' } });
      await secondRefetch;
    });
    expect(result.current.statusByFileNodeId).toEqual({ 'file-1': 'added' });

    // The older, slower request resolving afterward must not overwrite the newer result.
    await act(async () => {
      resolveFirst({ statusByFileNodeId: { 'file-1': 'untracked' } });
      await firstRefetch;
    });
    expect(result.current.statusByFileNodeId).toEqual({ 'file-1': 'added' });
  });

  it('ignores a resolved load after unmount (no state update)', async () => {
    let resolve!: (value: { statusByFileNodeId: Record<string, never> }) => void;
    mockGetGitTreeStatus.mockReturnValue(
      new Promise((resolveFunction) => {
        resolve = resolveFunction;
      }),
    );
    const { unmount } = renderHook(() => useGitTreeStatus('proj1'));
    unmount();
    await act(async () => {
      resolve({ statusByFileNodeId: {} });
    });
    expect(mockGetGitTreeStatus).toHaveBeenCalled();
  });
});

describe('useGitTreeStatus for a project known not to be connected', () => {
  beforeEach(() => mockGetGitTreeStatus.mockReset());

  it('reads nothing and shows no badges, so no 404 is requested', async () => {
    const { result } = renderHook(() => useGitTreeStatus('proj1', false));
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.statusByFileNodeId).toEqual({});
    await act(async () => {
      await result.current.refetch();
    });
    expect(mockGetGitTreeStatus).not.toHaveBeenCalled();
  });

  it('reads the badges as soon as the project is known to be connected', async () => {
    mockGetGitTreeStatus.mockResolvedValue({ statusByFileNodeId: { 'file-1': 'modified' } });
    const { result, rerender } = renderHook(({ enabled }) => useGitTreeStatus('proj1', enabled), {
      initialProps: { enabled: false },
    });
    rerender({ enabled: true });
    await waitFor(() => expect(result.current.statusByFileNodeId).toEqual({ 'file-1': 'modified' }));
  });
});
