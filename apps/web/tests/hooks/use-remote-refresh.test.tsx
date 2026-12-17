import { act, renderHook, waitFor } from '@testing-library/react';
import { useRemoteRefresh } from '@/hooks/use-remote-refresh';
import { ApiError } from '@/lib/api/transport';
import { DATA_CENTER_SERVER_REFUSAL_MESSAGES } from '@/components/git/repository-error-messages';

const mockStartRemoteRefresh = jest.fn();
const mockGetGitOperation = jest.fn();

jest.mock('@/lib/api/git', () => ({
  ...jest.requireActual('@/lib/api/git'),
  startRemoteRefresh: (...parameters: unknown[]) => mockStartRemoteRefresh(...parameters),
  getGitOperation: (...parameters: unknown[]) => mockGetGitOperation(...parameters),
}));

jest.useFakeTimers();

function operation(state: string, errorCode: string | null = null) {
  return { id: 'op-fetch', kind: 'FETCH', state, progress: 0, errorCode, driftSummary: null };
}

beforeEach(() => {
  jest.clearAllMocks();
  mockStartRemoteRefresh.mockResolvedValue({ operationId: 'op-fetch', projectId: 'proj1' });
  mockGetGitOperation.mockResolvedValue(operation('RUNNING'));
});

afterEach(() => {
  jest.clearAllTimers();
});

/** Calls `start()` and lets the queue request settle. */
async function startAndSettle(result: { current: { start: () => void } }) {
  await act(async () => {
    result.current.start();
    await Promise.resolve();
    await Promise.resolve();
  });
}

describe('useRemoteRefresh', () => {
  test('queues a fetch, polls it, and refreshes the read models once it succeeds', async () => {
    const onSettled = jest.fn();
    const { result } = renderHook(() => useRemoteRefresh('proj1', onSettled));

    await startAndSettle(result);
    expect(mockStartRemoteRefresh).toHaveBeenCalledWith('proj1');
    await waitFor(() => expect(mockGetGitOperation).toHaveBeenCalledWith('proj1', 'op-fetch'));
    expect(result.current.pending).toBe(true);
    expect(onSettled).not.toHaveBeenCalled();

    mockGetGitOperation.mockResolvedValue(operation('SUCCEEDED'));
    await act(async () => {
      jest.advanceTimersByTime(1500);
    });

    await waitFor(() => expect(onSettled).toHaveBeenCalledTimes(1));
    expect(result.current.pending).toBe(false);
    expect(result.current.message).toBeNull();

    const callsAtSuccess = mockGetGitOperation.mock.calls.length;
    await act(async () => {
      jest.advanceTimersByTime(10_000);
    });
    expect(mockGetGitOperation.mock.calls.length).toBe(callsAtSuccess);
  });

  test('a second start() while a check is pending queues nothing more', async () => {
    const { result } = renderHook(() => useRemoteRefresh('proj1', jest.fn()));

    await startAndSettle(result);
    await startAndSettle(result);

    expect(mockStartRemoteRefresh).toHaveBeenCalledTimes(1);
  });

  test("a check that another member's git action went before is not reported as a failure", async () => {
    const { result } = renderHook(() => useRemoteRefresh('proj1', jest.fn()));
    await startAndSettle(result);
    mockGetGitOperation.mockResolvedValue(operation('ABORTED'));
    await act(async () => {
      jest.advanceTimersByTime(1500);
    });

    await waitFor(() => expect(result.current.pending).toBe(false));
    expect(result.current.message).toEqual({ tone: 'neutral', text: expect.stringMatching(/checked again automatically/) });
  });

  test('a failed fetch still refreshes the read models and explains the failure', async () => {
    const onSettled = jest.fn();
    const { result } = renderHook(() => useRemoteRefresh('proj1', onSettled));
    await startAndSettle(result);
    await waitFor(() => expect(mockGetGitOperation).toHaveBeenCalledTimes(1));

    mockGetGitOperation.mockResolvedValue(operation('FAILED', 'authentication_failed'));
    await act(async () => {
      jest.advanceTimersByTime(1500);
    });

    // An auth failure flips the stored status to "Reconnect needed" server-side, so the status must be
    // re-read even though the check itself failed.
    await waitFor(() => expect(onSettled).toHaveBeenCalledTimes(1));
    expect(result.current.message).toEqual({
      tone: 'error',
      text: 'The stored credential was rejected. Rotate it and try again.',
    });
    expect(result.current.pending).toBe(false);
  });

  test('an expired connection is reported with the way to get it going again', async () => {
    const { result } = renderHook(() => useRemoteRefresh('proj1', jest.fn()));
    await startAndSettle(result);
    await waitFor(() => expect(mockGetGitOperation).toHaveBeenCalledTimes(1));

    mockGetGitOperation.mockResolvedValue(operation('FAILED', 'connection_expired'));
    await act(async () => {
      jest.advanceTimersByTime(1500);
    });

    await waitFor(() => expect(result.current.message?.text).toMatch(/expired.*connect it again/));
  });

  test('a remote host the egress policy refuses is named as such, not as unreachable', async () => {
    const { result } = renderHook(() => useRemoteRefresh('proj1', jest.fn()));
    await startAndSettle(result);
    await waitFor(() => expect(mockGetGitOperation).toHaveBeenCalledTimes(1));

    mockGetGitOperation.mockResolvedValue(operation('FAILED', 'remote_host_not_allowed'));
    await act(async () => {
      jest.advanceTimersByTime(1500);
    });

    await waitFor(() =>
      expect(result.current.message).toEqual({
        tone: 'error',
        text: "This server is not allowed to reach the repository's host. Ask an administrator to add it to the git egress allowlist.",
      }),
    );
  });

  test('a Data Center server address the policy refuses is named as such', async () => {
    const { result } = renderHook(() => useRemoteRefresh('proj1', jest.fn()));
    await startAndSettle(result);
    await waitFor(() => expect(mockGetGitOperation).toHaveBeenCalledTimes(1));

    mockGetGitOperation.mockResolvedValue(operation('FAILED', 'remote_address_not_permitted'));
    await act(async () => {
      jest.advanceTimersByTime(1500);
    });

    await waitFor(() =>
      expect(result.current.message).toEqual({
        tone: 'error',
        text: DATA_CENTER_SERVER_REFUSAL_MESSAGES.remote_address_not_permitted,
      }),
    );
  });

  test('an unrecognized failure code falls back to generic wording', async () => {
    const { result } = renderHook(() => useRemoteRefresh('proj1', jest.fn()));
    await startAndSettle(result);
    await waitFor(() => expect(mockGetGitOperation).toHaveBeenCalledTimes(1));

    mockGetGitOperation.mockResolvedValue(operation('FAILED', 'FETCH_FAILED'));
    await act(async () => {
      jest.advanceTimersByTime(1500);
    });

    await waitFor(() =>
      expect(result.current.message).toEqual({ tone: 'error', text: "Couldn't check the remote for updates." }),
    );
  });

  test('a busy repository is reported neutrally, without polling anything', async () => {
    mockStartRemoteRefresh.mockRejectedValueOnce(new ApiError(409, 'git_operation_in_progress', 'busy'));
    const onSettled = jest.fn();
    const { result } = renderHook(() => useRemoteRefresh('proj1', onSettled));

    await startAndSettle(result);

    await waitFor(() =>
      expect(result.current.message).toEqual({
        tone: 'neutral',
        text: 'Another git operation is running. The remote is checked again automatically every few seconds, so there is nothing to retry.',
      }),
    );
    expect(result.current.pending).toBe(false);
    expect(mockGetGitOperation).not.toHaveBeenCalled();
    expect(onSettled).not.toHaveBeenCalled();
  });

  test('an HTTP refusal of the queue request surfaces as an error', async () => {
    mockStartRemoteRefresh.mockRejectedValueOnce(new ApiError(404, 'repository_not_connected', 'none'));
    const { result } = renderHook(() => useRemoteRefresh('proj1', jest.fn()));

    await startAndSettle(result);

    await waitFor(() =>
      expect(result.current.message).toEqual({ tone: 'error', text: 'This project has no connected repository.' }),
    );
    expect(result.current.pending).toBe(false);
  });

  test('a network failure of the queue request surfaces as an error, not a stuck spinner', async () => {
    mockStartRemoteRefresh.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    const { result } = renderHook(() => useRemoteRefresh('proj1', jest.fn()));

    await startAndSettle(result);

    await waitFor(() =>
      expect(result.current.message).toEqual({ tone: 'error', text: "Couldn't check the remote for updates." }),
    );
    expect(result.current.pending).toBe(false);
  });

  test('a transient poll failure keeps polling until the operation settles', async () => {
    const onSettled = jest.fn();
    const { result } = renderHook(() => useRemoteRefresh('proj1', onSettled));
    mockGetGitOperation.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    await startAndSettle(result);
    await waitFor(() => expect(mockGetGitOperation).toHaveBeenCalledTimes(1));
    expect(result.current.pending).toBe(true);

    mockGetGitOperation.mockResolvedValue(operation('SUCCEEDED'));
    await act(async () => {
      jest.advanceTimersByTime(1500);
    });

    await waitFor(() => expect(onSettled).toHaveBeenCalledTimes(1));
    expect(result.current.pending).toBe(false);
  });

  test('clear() dismisses a lingering message', async () => {
    mockStartRemoteRefresh.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    const { result } = renderHook(() => useRemoteRefresh('proj1', jest.fn()));
    await startAndSettle(result);
    await waitFor(() => expect(result.current.message).not.toBeNull());

    act(() => result.current.clear());

    expect(result.current.message).toBeNull();
  });
});
