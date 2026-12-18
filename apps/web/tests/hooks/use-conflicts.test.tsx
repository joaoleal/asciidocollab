import { renderHook, act, waitFor } from '@testing-library/react';
import { useConflicts } from '@/hooks/use-conflicts';
import {
  completePull,
  getConflicts,
  getGitOperation,
  resolveConflict,
  undoPull,
} from '@/lib/api/git';
import { ApiError } from '@/lib/api/transport';
import { conflictSideLabels } from '@/lib/git/conflict-side-labels';
import type { ConflictListDto } from '@asciidocollab/shared';

jest.mock('@/lib/api/git', () => ({
  getConflicts: jest.fn(),
  resolveConflict: jest.fn(),
  completePull: jest.fn(),
  undoPull: jest.fn(),
  getGitOperation: jest.fn(),
  isGitOperationTerminal: jest.fn((state: string) => ['SUCCEEDED', 'FAILED', 'ABORTED'].includes(state)),
}));

const mockGetConflicts = getConflicts as jest.MockedFunction<typeof getConflicts>;
const mockResolveConflict = resolveConflict as jest.MockedFunction<typeof resolveConflict>;
const mockCompletePull = completePull as jest.MockedFunction<typeof completePull>;
const mockUndoPull = undoPull as jest.MockedFunction<typeof undoPull>;
const mockGetGitOperation = getGitOperation as jest.MockedFunction<typeof getGitOperation>;

const LIST: ConflictListDto = {
  inProgress: true,
  operationId: 'op1',
  operationKind: 'PULL',
  targetBranch: null,
  files: [
    { path: 'a.adoc', isBinary: false, resolved: false },
    { path: 'b.adoc', isBinary: false, resolved: false },
  ],
};

beforeEach(() => {
  jest.clearAllMocks();
  jest.useFakeTimers();
});

afterEach(() => {
  jest.useRealTimers();
});

describe('useConflicts loading', () => {
  it('loads the conflict list for a paused pull', async () => {
    mockGetConflicts.mockResolvedValue(LIST);
    const onResolvedAndCleared = jest.fn();
    const { result } = renderHook(() => useConflicts('proj1', onResolvedAndCleared));

    expect(result.current.loading).toBe(true);
    await waitFor(() => expect(result.current.loading).toBe(false));

    expect(result.current.files).toEqual(LIST.files);
    expect(result.current.operationId).toBe('op1');
    expect(result.current.error).toBeNull();
    expect(result.current.allResolved).toBe(false);
  });

  it('resolves to not-in-conflict (not an error) when nothing is paused on conflicts', async () => {
    mockGetConflicts.mockResolvedValue({ inProgress: false, files: [] });
    const { result } = renderHook(() => useConflicts('proj1', jest.fn()));

    await waitFor(() => expect(result.current.loading).toBe(false));

    expect(result.current.files).toEqual([]);
    expect(result.current.operationId).toBeNull();
    expect(result.current.operationKind).toBeNull();
    expect(result.current.error).toBeNull();
  });

  it('clears the list without an error when a re-read finds nothing paused any more', async () => {
    mockGetConflicts.mockResolvedValueOnce(LIST).mockResolvedValueOnce({ inProgress: false, files: [] });
    const { result } = renderHook(() => useConflicts('proj1', jest.fn()));
    await waitFor(() => expect(result.current.files).toEqual(LIST.files));

    await act(async () => {
      await result.current.refetch();
    });

    expect(result.current.files).toEqual([]);
    expect(result.current.operationId).toBeNull();
    expect(result.current.error).toBeNull();
  });

  it('resolves to not-in-conflict (not an error) on a 404 for a project that is not there', async () => {
    mockGetConflicts.mockRejectedValue(new ApiError(404, 'NOT_FOUND', 'no conflicts'));
    const { result } = renderHook(() => useConflicts('proj1', jest.fn()));

    await waitFor(() => expect(result.current.loading).toBe(false));

    expect(result.current.files).toEqual([]);
    expect(result.current.operationId).toBeNull();
    expect(result.current.error).toBeNull();
  });

  it('surfaces a genuinely unexpected load failure as an error', async () => {
    mockGetConflicts.mockRejectedValue(new ApiError(500, 'INTERNAL_ERROR', 'boom'));
    const { result } = renderHook(() => useConflicts('proj1', jest.fn()));

    await waitFor(() => expect(result.current.loading).toBe(false));

    expect(result.current.error).not.toBeNull();
  });

  it('surfaces a network failure as an error', async () => {
    mockGetConflicts.mockRejectedValue(new Error('network down'));
    const { result } = renderHook(() => useConflicts('proj1', jest.fn()));

    await waitFor(() => expect(result.current.loading).toBe(false));

    expect(result.current.error).not.toBeNull();
  });

  it('ignores a resolved load after unmount (no state update)', async () => {
    let resolveLoad!: (value: ConflictListDto) => void;
    mockGetConflicts.mockReturnValue(
      new Promise((resolveFunction) => {
        resolveLoad = resolveFunction;
      }),
    );
    const { unmount } = renderHook(() => useConflicts('proj1', jest.fn()));
    unmount();
    await act(async () => {
      resolveLoad(LIST);
    });
    expect(mockGetConflicts).toHaveBeenCalled();
  });

  it('ignores an older list load resolving after a newer one', async () => {
    let resolveFirst!: (value: ConflictListDto) => void;
    let resolveSecond!: (value: ConflictListDto) => void;
    mockGetConflicts
      .mockImplementationOnce(() => new Promise((resolve) => { resolveFirst = resolve; }))
      .mockImplementationOnce(() => new Promise((resolve) => { resolveSecond = resolve; }));

    const { result } = renderHook(() => useConflicts('proj1', jest.fn()));
    expect(result.current.loading).toBe(true);

    // Start a second (newer) load before the mount's (older) load has resolved.
    let refetchPromise!: Promise<void>;
    act(() => {
      refetchPromise = result.current.refetch();
    });

    const NEWER: ConflictListDto = {
      inProgress: true,
      operationId: 'op2',
      operationKind: 'PULL',
      targetBranch: null,
      files: [{ path: 'c.adoc', isBinary: false, resolved: false }],
    };

    // The newer load resolves first.
    await act(async () => {
      resolveSecond(NEWER);
      await refetchPromise;
    });
    expect(result.current.operationId).toBe('op2');
    expect(result.current.files).toEqual(NEWER.files);

    // The older (mount) load resolves last, with stale data — it must not overwrite the newer state.
    await act(async () => {
      resolveFirst(LIST);
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(result.current.operationId).toBe('op2');
    expect(result.current.files).toEqual(NEWER.files);
    expect(result.current.loading).toBe(false);
  });
});

// `useProjectGit` mounts this hook unconditionally, so the list has to load when the PANEL opens,
// not once at mount: the editor usually mounts against a healthy repository (`getConflicts` 404s and
// the list settles empty) long before the pull that pauses on conflicts even starts. Loading only at
// mount left a panel opened after that pull showing "No conflicting files." with Complete disabled.
/** The hook with its list on screen. */
async function loaded() {
  mockGetConflicts.mockResolvedValueOnce(LIST);
  const rendered = renderHook(() => useConflicts('proj1', jest.fn()));
  await waitFor(() => expect(rendered.result.current.loading).toBe(false));
  return rendered;
}

describe('useConflicts re-reading the list', () => {
  it('keeps the list on screen while it is read again, so open merge editors stay', async () => {
    const { result } = await loaded();
    let answer!: (value: ConflictListDto) => void;
    mockGetConflicts.mockReturnValueOnce(new Promise((resolve) => { answer = resolve; }));

    let refetched!: Promise<void>;
    act(() => {
      refetched = result.current.refetch();
    });
    expect(result.current.loading).toBe(false);
    expect(result.current.files).toEqual(LIST.files);

    const updated = { ...LIST, files: [{ path: 'a.adoc', isBinary: false, resolved: true }] };
    await act(async () => {
      answer(updated);
      await refetched;
    });
    expect(result.current.files).toEqual(updated.files);
  });

  it.each([
    ['an HTTP error', new ApiError(500, 'INTERNAL_ERROR', 'boom')],
    ['a network failure', new Error('network down')],
  ])('keeps the list and says it may be out of date after %s', async (_name, failure) => {
    const { result } = await loaded();
    mockGetConflicts.mockRejectedValueOnce(failure);

    await act(() => result.current.refetch());

    expect(result.current.files).toEqual(LIST.files);
    expect(result.current.operationId).toBe('op1');
    expect(result.current.error).toMatch(/may be out of date/);
    expect(result.current.loading).toBe(false);
  });

  it('clears the list without an error once nothing is paused any more', async () => {
    const { result } = await loaded();
    mockGetConflicts.mockRejectedValueOnce(new ApiError(404, 'NOT_FOUND', 'no conflicts'));

    await act(() => result.current.refetch());

    expect(result.current.files).toEqual([]);
    expect(result.current.operationId).toBeNull();
    expect(result.current.error).toBeNull();
  });
});

describe('useConflicts enabled gating', () => {
  it('does not fetch while disabled, and does not sit in loading either', async () => {
    mockGetConflicts.mockResolvedValue(LIST);
    const { result } = renderHook(() => useConflicts('proj1', jest.fn(), { enabled: false }));

    await waitFor(() => expect(result.current.loading).toBe(false));

    expect(mockGetConflicts).not.toHaveBeenCalled();
    expect(result.current.files).toEqual([]);
    expect(result.current.operationId).toBeNull();
    expect(result.current.error).toBeNull();
  });

  it('loads the current conflict list once enabled — the panel opened after a pull paused', async () => {
    mockGetConflicts.mockResolvedValue(LIST);
    const { result, rerender } = renderHook(
      ({ open }: { open: boolean }) => useConflicts('proj1', jest.fn(), { enabled: open }),
      { initialProps: { open: false } },
    );
    expect(mockGetConflicts).not.toHaveBeenCalled();

    rerender({ open: true });

    await waitFor(() => expect(result.current.files).toEqual(LIST.files));
    expect(mockGetConflicts).toHaveBeenCalledWith('proj1');
    expect(result.current.operationId).toBe('op1');
    expect(result.current.allResolved).toBe(false);
  });

  it('reloads on a re-open rather than showing the previous open\'s list', async () => {
    mockGetConflicts.mockResolvedValue(LIST);
    const { result, rerender } = renderHook(
      ({ open }: { open: boolean }) => useConflicts('proj1', jest.fn(), { enabled: open }),
      { initialProps: { open: true } },
    );
    await waitFor(() => expect(result.current.files).toEqual(LIST.files));

    rerender({ open: false });

    const NEWER: ConflictListDto = {
      inProgress: true,
      operationId: 'op2',
      operationKind: 'PULL',
      targetBranch: null,
      files: [{ path: 'c.adoc', isBinary: false, resolved: false }],
    };
    mockGetConflicts.mockResolvedValue(NEWER);
    rerender({ open: true });

    await waitFor(() => expect(result.current.files).toEqual(NEWER.files));
    expect(result.current.operationId).toBe('op2');
  });

  it('defaults to enabled when no options are passed', async () => {
    mockGetConflicts.mockResolvedValue(LIST);
    const { result } = renderHook(() => useConflicts('proj1', jest.fn()));

    await waitFor(() => expect(result.current.loading).toBe(false));

    expect(mockGetConflicts).toHaveBeenCalledWith('proj1');
    expect(result.current.files).toEqual(LIST.files);
  });
});

describe('useConflicts resolve', () => {
  it('resolves a file then refetches, flipping allResolved once every file is resolved', async () => {
    mockGetConflicts.mockResolvedValueOnce(LIST);
    const { result } = renderHook(() => useConflicts('proj1', jest.fn()));
    await waitFor(() => expect(result.current.loading).toBe(false));

    mockResolveConflict.mockResolvedValue({ resolved: true });
    mockGetConflicts.mockResolvedValueOnce({
      inProgress: true,
      operationId: 'op1',
      operationKind: 'PULL',
      targetBranch: null,
      files: [
        { path: 'a.adoc', isBinary: false, resolved: true },
        { path: 'b.adoc', isBinary: false, resolved: false },
      ],
    });

    await act(async () => {
      await result.current.resolve('a.adoc', 'ours');
    });

    expect(mockResolveConflict).toHaveBeenCalledWith('proj1', 'a.adoc', { resolution: 'ours', mergedContent: undefined });
    expect(result.current.allResolved).toBe(false);

    mockGetConflicts.mockResolvedValueOnce({
      inProgress: true,
      operationId: 'op1',
      operationKind: 'PULL',
      targetBranch: null,
      files: [
        { path: 'a.adoc', isBinary: false, resolved: true },
        { path: 'b.adoc', isBinary: false, resolved: true },
      ],
    });

    await act(async () => {
      await result.current.resolve('b.adoc', 'theirs');
    });

    expect(result.current.allResolved).toBe(true);
  });

  it('passes mergedContent through for a merged resolution', async () => {
    mockGetConflicts.mockResolvedValue(LIST);
    const { result } = renderHook(() => useConflicts('proj1', jest.fn()));
    await waitFor(() => expect(result.current.loading).toBe(false));

    mockResolveConflict.mockResolvedValue({ resolved: true });

    await act(async () => {
      await result.current.resolve('a.adoc', 'merged', { content: 'final text', stagesVersion: 'v1' });
    });

    expect(mockResolveConflict).toHaveBeenCalledWith('proj1', 'a.adoc', {
      resolution: 'merged',
      mergedContent: 'final text',
      stagesVersion: 'v1',
    });
  });
});

/** One text file of a conflict list. */
const file = (path: string, resolved: boolean) => ({ path, isBinary: false, resolved });

describe('useConflicts complete', () => {
  it('polls the queued operation to SUCCEEDED, then refetches and fires onResolvedAndCleared', async () => {
    mockGetConflicts.mockResolvedValue({ inProgress: true, operationId: 'op1', operationKind: 'PULL', targetBranch: null, files: [] });
    const onResolvedAndCleared = jest.fn();
    const { result } = renderHook(() => useConflicts('proj1', onResolvedAndCleared));
    await waitFor(() => expect(result.current.loading).toBe(false));

    mockCompletePull.mockResolvedValue({ operationId: 'complete-op' });
    mockGetGitOperation.mockResolvedValue({
      id: 'complete-op',
      kind: 'RESOLVE',
      state: 'SUCCEEDED',
      progress: 100,
      errorCode: null,
      driftSummary: null,
    });

    act(() => {
      result.current.complete();
    });
    expect(result.current.completing).toBe(true);

    await act(async () => {
      await jest.advanceTimersByTimeAsync(0);
    });

    await waitFor(() => expect(result.current.completing).toBe(false));
    expect(onResolvedAndCleared).toHaveBeenCalled();
  });

  it('SUCCEEDED with a dropped-change drift summary shows a neutral recovery message', async () => {
    mockGetConflicts.mockResolvedValue({ inProgress: true, operationId: 'op1', operationKind: 'PULL', targetBranch: null, files: [] });
    const onResolvedAndCleared = jest.fn();
    const { result } = renderHook(() => useConflicts('proj1', onResolvedAndCleared));
    await waitFor(() => expect(result.current.loading).toBe(false));

    mockCompletePull.mockResolvedValue({ operationId: 'complete-op' });
    mockGetGitOperation.mockResolvedValue({
      id: 'complete-op',
      kind: 'RESOLVE',
      state: 'SUCCEEDED',
      progress: 100,
      errorCode: null,
      driftSummary: {
        total: 1,
        droppedCount: 1,
        anomalies: [{ path: 'docs', kind: 'content_dropped_folder_occupies_path', applied: false }],
      },
    });

    act(() => {
      result.current.complete();
    });

    await act(async () => {
      await jest.advanceTimersByTimeAsync(0);
    });

    await waitFor(() => expect(result.current.completing).toBe(false));
    expect(onResolvedAndCleared).toHaveBeenCalled();
    expect(result.current.message?.tone).toBe('neutral');
    expect(result.current.message?.text).toContain('Conflicts resolved');
    expect(result.current.message?.text).toContain('docs');
    expect(result.current.message?.text).toContain('Remove or rename the folder');
    expect(result.current.message?.text).toContain('try the operation again');
    expect(result.current.message?.text).not.toContain('pull again');
  });

  it('SUCCEEDED with no drift summary sets no message', async () => {
    mockGetConflicts.mockResolvedValue({ inProgress: true, operationId: 'op1', operationKind: 'PULL', targetBranch: null, files: [] });
    const onResolvedAndCleared = jest.fn();
    const { result } = renderHook(() => useConflicts('proj1', onResolvedAndCleared));
    await waitFor(() => expect(result.current.loading).toBe(false));

    mockCompletePull.mockResolvedValue({ operationId: 'complete-op' });
    mockGetGitOperation.mockResolvedValue({
      id: 'complete-op',
      kind: 'RESOLVE',
      state: 'SUCCEEDED',
      progress: 100,
      errorCode: null,
      driftSummary: null,
    });

    act(() => {
      result.current.complete();
    });

    await act(async () => {
      await jest.advanceTimersByTimeAsync(0);
    });

    await waitFor(() => expect(result.current.completing).toBe(false));
    expect(onResolvedAndCleared).toHaveBeenCalled();
    expect(result.current.message).toBeNull();
  });

  it('shows which files need another decision when completing found them changed, and says so until one is resolved', async () => {
    const list = { inProgress: true as const, operationId: 'op1', operationKind: 'PULL' as const, targetBranch: null };
    mockGetConflicts.mockResolvedValue({ ...list, files: [file('a.adoc', true), file('b.adoc', true)] });
    const { result } = renderHook(() => useConflicts('proj1', jest.fn()));
    await waitFor(() => expect(result.current.allResolved).toBe(true));

    mockGetConflicts.mockResolvedValue({ ...list, files: [file('a.adoc', false), file('b.adoc', true)] });
    mockCompletePull.mockRejectedValue(new ApiError(409, 'conflicts_reopened', 'changed'));
    act(() => {
      result.current.complete();
    });

    await waitFor(() => expect(result.current.allResolved).toBe(false));
    expect(result.current.files.map((each) => each.resolved)).toEqual([false, true]);
    expect(result.current.completing).toBe(false);
    expect(result.current.message).toMatchObject({ tone: 'error', text: expect.stringContaining('nothing was lost') });

    mockResolveConflict.mockResolvedValue({ resolved: true });
    await act(async () => {
      await result.current.resolve('a.adoc', 'ours');
    });
    expect(result.current.message).toBeNull();
  });

  it('an older poll tick resolving after a newer tick does not incorrectly settle complete()', async () => {
    mockGetConflicts.mockResolvedValue({ inProgress: true, operationId: 'op1', operationKind: 'PULL', targetBranch: null, files: [] });
    const onResolvedAndCleared = jest.fn();
    const { result } = renderHook(() => useConflicts('proj1', onResolvedAndCleared));
    await waitFor(() => expect(result.current.loading).toBe(false));

    mockCompletePull.mockResolvedValue({ operationId: 'complete-op' });
    let resolveTick1!: (value: Awaited<ReturnType<typeof getGitOperation>>) => void;
    let resolveTick2!: (value: Awaited<ReturnType<typeof getGitOperation>>) => void;
    mockGetGitOperation
      .mockImplementationOnce(() => new Promise((resolve) => { resolveTick1 = resolve; }))
      .mockImplementationOnce(() => new Promise((resolve) => { resolveTick2 = resolve; }));

    act(() => {
      result.current.complete();
    });
    expect(result.current.completing).toBe(true);

    await act(async () => {
      await jest.advanceTimersByTimeAsync(0);
    });
    await waitFor(() => expect(mockGetGitOperation).toHaveBeenCalledTimes(1));

    // A second (newer) tick starts before the first (older) tick has resolved.
    await act(async () => {
      await jest.advanceTimersByTimeAsync(1500);
    });
    await waitFor(() => expect(mockGetGitOperation).toHaveBeenCalledTimes(2));

    // The newer tick resolves first, with a still-running status.
    await act(async () => {
      resolveTick2({
        id: 'complete-op',
        kind: 'RESOLVE',
        state: 'RUNNING',
        progress: 10,
        errorCode: null,
        driftSummary: null,
      });
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(result.current.completing).toBe(true);

    // The older tick resolves last, with a stale SUCCEEDED status — since a newer tick has already
    // been observed as still running, this must be ignored rather than incorrectly settling complete().
    await act(async () => {
      resolveTick1({
        id: 'complete-op',
        kind: 'RESOLVE',
        state: 'SUCCEEDED',
        progress: 100,
        errorCode: null,
        driftSummary: null,
      });
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(result.current.completing).toBe(true);
    expect(onResolvedAndCleared).not.toHaveBeenCalled();
  });

  it('maps a 409 unresolved_conflicts refusal to an error message', async () => {
    mockGetConflicts.mockResolvedValue({ inProgress: true, operationId: 'op1', operationKind: 'PULL', targetBranch: null, files: [] });
    const { result } = renderHook(() => useConflicts('proj1', jest.fn()));
    await waitFor(() => expect(result.current.loading).toBe(false));

    mockCompletePull.mockRejectedValue(new ApiError(409, 'unresolved_conflicts', 'still unresolved'));

    await act(async () => {
      result.current.complete();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(result.current.completing).toBe(false);
    expect(result.current.message).toEqual({
      tone: 'error',
      text: 'Every conflicting file must be resolved first.',
    });
  });
});

describe('useConflicts undo', () => {
  it('polls the queued operation to SUCCEEDED, then refetches and fires onResolvedAndCleared', async () => {
    mockGetConflicts.mockResolvedValue({ inProgress: true, operationId: 'op1', operationKind: 'PULL', targetBranch: null, files: [] });
    const onResolvedAndCleared = jest.fn();
    const { result } = renderHook(() => useConflicts('proj1', onResolvedAndCleared));
    await waitFor(() => expect(result.current.loading).toBe(false));

    mockUndoPull.mockResolvedValue({ operationId: 'undo-op' });
    mockGetGitOperation.mockResolvedValue({
      id: 'undo-op',
      kind: 'UNDO_PULL',
      state: 'SUCCEEDED',
      progress: 100,
      errorCode: null,
      driftSummary: null,
    });

    act(() => {
      result.current.undo();
    });
    expect(result.current.completing).toBe(true);
    // Named, so that a conflict somebody else's operation paused on is never the one abandoned.
    expect(mockUndoPull).toHaveBeenCalledWith('proj1', 'op1');

    await act(async () => {
      await jest.advanceTimersByTimeAsync(0);
    });

    await waitFor(() => expect(result.current.completing).toBe(false));
    expect(onResolvedAndCleared).toHaveBeenCalled();
  });

  it('maps a 409 nothing_to_undo refusal to an error message', async () => {
    mockGetConflicts.mockResolvedValue({ inProgress: true, operationId: 'op1', operationKind: 'PULL', targetBranch: null, files: [] });
    const { result } = renderHook(() =>
      useConflicts('proj1', jest.fn(), { operationKind: 'PULL', branch: 'main' }),
    );
    await waitFor(() => expect(result.current.loading).toBe(false));

    mockUndoPull.mockRejectedValue(new ApiError(409, 'nothing_to_undo', 'nothing to undo'));

    await act(async () => {
      result.current.undo();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(result.current.completing).toBe(false);
    expect(result.current.message).toEqual({
      tone: 'error',
      text: 'There is no paused pull to undo.',
    });
  });

  it('an op ending ABORTED (undo-pull Case A) is a success — panel cleared, refetch called, no error toast', async () => {
    mockGetConflicts.mockResolvedValue({ inProgress: true, operationId: 'op1', operationKind: 'PULL', targetBranch: null, files: [] });
    const onResolvedAndCleared = jest.fn();
    const { result } = renderHook(() => useConflicts('proj1', onResolvedAndCleared));
    await waitFor(() => expect(result.current.loading).toBe(false));

    // Abandoning a paused pull leaves its op terminally ABORTED — that IS the successful undo, and its
    // `driftSummary` (if any) is the abandoned pull's, not the undo's own. The hook must treat this as
    // success: clear the panel and refresh, surfacing NEITHER an "aborted" error NOR a false drift
    // banner from that summary.
    mockUndoPull.mockResolvedValue({ operationId: 'undo-op' });
    mockGetGitOperation.mockResolvedValue({
      id: 'undo-op',
      kind: 'UNDO_PULL',
      state: 'ABORTED',
      progress: 100,
      errorCode: null,
      driftSummary: {
        total: 1,
        droppedCount: 1,
        anomalies: [{ path: 'docs', kind: 'content_dropped_folder_occupies_path', applied: false }],
      },
    });

    act(() => {
      result.current.undo();
    });

    await act(async () => {
      await jest.advanceTimersByTimeAsync(0);
    });

    await waitFor(() => expect(result.current.completing).toBe(false));
    expect(onResolvedAndCleared).toHaveBeenCalled();
    // No error toast, and no drift banner conjured from the abandoned pull's summary.
    expect(result.current.message).toBeNull();
  });

  it('SUCCEEDED with no drift summary sets no message (no recovery-handle noise)', async () => {
    mockGetConflicts.mockResolvedValue({ inProgress: true, operationId: 'op1', operationKind: 'PULL', targetBranch: null, files: [] });
    const onResolvedAndCleared = jest.fn();
    const { result } = renderHook(() => useConflicts('proj1', onResolvedAndCleared));
    await waitFor(() => expect(result.current.loading).toBe(false));

    mockUndoPull.mockResolvedValue({ operationId: 'undo-op' });
    mockGetGitOperation.mockResolvedValue({
      id: 'undo-op',
      kind: 'UNDO_PULL',
      state: 'SUCCEEDED',
      progress: 100,
      errorCode: null,
      driftSummary: null,
    });

    act(() => {
      result.current.undo();
    });

    await act(async () => {
      await jest.advanceTimersByTimeAsync(0);
    });

    await waitFor(() => expect(result.current.completing).toBe(false));
    expect(onResolvedAndCleared).toHaveBeenCalled();
    expect(result.current.message).toBeNull();
  });
});

describe('useConflicts operation wording', () => {
  it('names a paused branch switch, not a pull, when a refusal has no more specific wording', async () => {
    mockGetConflicts.mockResolvedValue({ inProgress: true, operationId: 'op1', operationKind: 'BRANCH_SWITCH', targetBranch: null, files: [] });
    const { result } = renderHook(() =>
      useConflicts('proj1', jest.fn(), { operationKind: 'BRANCH_SWITCH', branch: 'feature' }),
    );
    await waitFor(() => expect(result.current.loading).toBe(false));

    mockCompletePull.mockRejectedValue(new Error('network down'));
    await act(async () => {
      result.current.complete();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(result.current.message).toEqual({ tone: 'error', text: "Couldn't complete the branch switch." });

    mockUndoPull.mockRejectedValue(new ApiError(409, 'nothing_to_undo', 'nothing to undo'));
    await act(async () => {
      result.current.undo();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(result.current.message).toEqual({ tone: 'error', text: 'There is no paused branch switch to undo.' });
  });
});

describe('useConflicts wording from the conflict list itself', () => {
  it('words a paused branch switch as one on the render its files first appear in, with no activity read', async () => {
    mockGetConflicts.mockResolvedValue({
      inProgress: true,
      operationId: 'op1',
      operationKind: 'BRANCH_SWITCH',
      targetBranch: 'feature',
      files: [{ path: 'a.adoc', isBinary: false, resolved: false }],
    });
    const seen: Array<{ files: number; undoAction: string }> = [];
    const { result } = renderHook(() => {
      const conflicts = useConflicts('proj1', jest.fn(), { branch: 'main' });
      seen.push({ files: conflicts.files.length, undoAction: conflicts.labels.undoAction });
      return conflicts;
    });

    await waitFor(() => expect(result.current.loading).toBe(false));

    expect(result.current.operationKind).toBe('BRANCH_SWITCH');
    expect(result.current.labels).toEqual(conflictSideLabels('BRANCH_SWITCH', 'feature'));
    // Never a render that shows the files under neutral or pull wording.
    expect(seen.filter((render) => render.files > 0).every((render) => render.undoAction === 'Undo switch')).toBe(true);
  });

  it('prefers the list’s operation over the caller’s earlier guess', async () => {
    mockGetConflicts.mockResolvedValue({ inProgress: true, operationId: 'op1', operationKind: 'PULL', targetBranch: null, files: [] });
    const { result } = renderHook(() => useConflicts('proj1', jest.fn(), { operationKind: 'BRANCH_SWITCH', branch: 'main' }));

    expect(result.current.labels.undoAction).toBe('Undo switch');
    await waitFor(() => expect(result.current.operationKind).toBe('PULL'));
    expect(result.current.labels.undoAction).toBe('Undo pull');
  });

  it('falls back to neutral wording when neither the list nor the caller names the operation', async () => {
    mockGetConflicts.mockRejectedValue(new ApiError(404, 'not_found', 'none'));
    const { result } = renderHook(() => useConflicts('proj1', jest.fn()));

    await waitFor(() => expect(result.current.loading).toBe(false));

    expect(result.current.operationKind).toBeNull();
    expect(result.current.labels.undoAction).toBe('Undo');
  });
});

describe('useConflicts pendingAction hygiene', () => {
  it('does not leak a settled round’s wording into the next round’s drift message', async () => {
    mockGetConflicts.mockResolvedValue({ inProgress: true, operationId: 'op1', operationKind: 'PULL', targetBranch: null, files: [] });
    const onResolvedAndCleared = jest.fn();
    const { result } = renderHook(() => useConflicts('proj1', onResolvedAndCleared));
    await waitFor(() => expect(result.current.loading).toBe(false));

    // Round 1: undo() settles via AWAITING_CONFLICT (paused again) — a non-terminal settle that, were
    // `pendingAction` never reset, would leave it stuck at 'undo' with nothing else to clear it.
    mockUndoPull.mockResolvedValue({ operationId: 'undo-op' });
    mockGetGitOperation.mockResolvedValueOnce({
      id: 'undo-op',
      kind: 'UNDO_PULL',
      state: 'AWAITING_CONFLICT',
      progress: 50,
      errorCode: null,
      driftSummary: null,
    });

    act(() => {
      result.current.undo();
    });
    await act(async () => {
      await jest.advanceTimersByTimeAsync(0);
    });
    await waitFor(() => expect(result.current.completing).toBe(false));
    expect(result.current.message).toEqual({ tone: 'neutral', text: 'Paused again — conflicts need resolving.' });

    // Round 2: complete() succeeds with drift. A leaked 'undo' would wrongly render the undo's
    // no-recovery wording instead of complete's retry wording.
    mockCompletePull.mockResolvedValue({ operationId: 'complete-op' });
    mockGetGitOperation.mockResolvedValueOnce({
      id: 'complete-op',
      kind: 'RESOLVE',
      state: 'SUCCEEDED',
      progress: 100,
      errorCode: null,
      driftSummary: {
        total: 1,
        droppedCount: 1,
        anomalies: [{ path: 'docs', kind: 'content_dropped_folder_occupies_path', applied: false }],
      },
    });

    act(() => {
      result.current.complete();
    });
    await act(async () => {
      await jest.advanceTimersByTimeAsync(0);
    });
    await waitFor(() => expect(result.current.completing).toBe(false));

    expect(result.current.message?.text).toContain('Conflicts resolved');
    expect(result.current.message?.text).toContain('try the operation again');
    expect(result.current.message?.text).not.toContain('Undo applied');
    expect(result.current.message?.text).not.toContain("recorded in the project's activity history");
  });
});
