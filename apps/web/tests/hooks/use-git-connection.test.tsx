import { act, renderHook } from '@testing-library/react';
import { useGitConnection } from '@/hooks/use-git-connection';
import { getGitConnection } from '@/lib/api/git';
import { ApiError } from '@/lib/api/transport';
import type { GitConnectionDto } from '@asciidocollab/shared';

jest.mock('@/lib/api/git', () => ({ getGitConnection: jest.fn() }));

const mockGetGitConnection = getGitConnection as jest.MockedFunction<typeof getGitConnection>;

const CONNECTED: GitConnectionDto = {
  connected: true,
  provider: 'gitlab',
  remoteUrl: 'https://gitlab.internal/docs/handbook.git',
  currentBranch: 'main',
  defaultBranch: 'main',
  connectedAt: '2026-12-01T10:00:00.000Z',
};

/** Stands in for a read's resolver until the read has started. */
function ignoreAnswer(): void {}

/**
 * Lets the mocked read answer and its state reach a render. `waitFor` would race its one-second
 * wall-clock deadline, which a stall on a loaded CI runner can use up before React gets to render;
 * `act` waits for the work itself, however long the machine takes.
 */
async function settleRead(): Promise<void> {
  await act(async () => {});
}

describe('useGitConnection', () => {
  beforeEach(() => mockGetGitConnection.mockReset());

  it('reports the connected remote and asks for the repository to be read', async () => {
    mockGetGitConnection.mockResolvedValue(CONNECTED);
    const { result } = renderHook(() => useGitConnection('proj1'));
    expect(result.current.state).toBe('loading');
    expect(result.current.readRepository).toBe(false);
    await settleRead();
    expect(result.current.state).toBe('connected');
    expect(result.current.connection).toEqual(CONNECTED);
    expect(result.current.readRepository).toBe(true);
    expect(mockGetGitConnection).toHaveBeenCalledWith('proj1');
  });

  it('reports a project without a repository as not connected, and asks for nothing to be read', async () => {
    mockGetGitConnection.mockResolvedValue({ connected: false });
    const { result } = renderHook(() => useGitConnection('proj1'));
    await settleRead();
    expect(result.current.state).toBe('not-connected');
    expect(result.current.connection).toBeNull();
    expect(result.current.readRepository).toBe(false);
  });

  it('on an HTTP error reports the read as failed and lets the repository reads decide', async () => {
    mockGetGitConnection.mockRejectedValue(new ApiError(500, 'INTERNAL_ERROR', 'boom'));
    const { result } = renderHook(() => useGitConnection('proj1'));
    await settleRead();
    expect(result.current.state).toBe('failed');
    expect(result.current.connection).toBeNull();
    expect(result.current.readRepository).toBe(true);
  });

  it('on a network failure reports the read as failed and lets the repository reads decide', async () => {
    mockGetGitConnection.mockRejectedValue(new TypeError('Failed to fetch'));
    const { result } = renderHook(() => useGitConnection('proj1'));
    await settleRead();
    expect(result.current.state).toBe('failed');
    expect(result.current.readRepository).toBe(true);
  });

  it('reads again on refetch, so a new connection is seen', async () => {
    mockGetGitConnection.mockResolvedValueOnce({ connected: false }).mockResolvedValueOnce(CONNECTED);
    const { result } = renderHook(() => useGitConnection('proj1'));
    await settleRead();
    expect(result.current.state).toBe('not-connected');
    await act(async () => {
      await result.current.refetch();
    });
    expect(result.current.state).toBe('connected');
    expect(mockGetGitConnection).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['not-connected', () => mockGetGitConnection.mockResolvedValueOnce({ connected: false })],
    ['connected', () => mockGetGitConnection.mockResolvedValueOnce(CONNECTED)],
    ['failed', () => mockGetGitConnection.mockRejectedValueOnce(new Error('offline'))],
  ])('resolves a refetch with what it found (%s), before that state reaches a render', async (expected, answer) => {
    mockGetGitConnection.mockResolvedValueOnce(CONNECTED);
    const { result } = renderHook(() => useGitConnection('proj1'));
    await settleRead();
    expect(result.current.state).toBe('connected');
    answer();
    let found: string | undefined;
    await act(async () => {
      found = await result.current.refetch();
    });
    expect(found).toBe(expected);
    expect(result.current.state).toBe(expected);
  });

  it('keeps the newer answer when an older read resolves after it', async () => {
    let resolveOlder: (value: GitConnectionDto) => void = ignoreAnswer;
    mockGetGitConnection
      .mockImplementationOnce(
        () =>
          new Promise<GitConnectionDto>((resolve) => {
            resolveOlder = resolve;
          }),
      )
      .mockResolvedValueOnce(CONNECTED);
    const { result } = renderHook(() => useGitConnection('proj1'));
    await act(async () => {
      await result.current.refetch();
    });
    expect(result.current.state).toBe('connected');
    await act(async () => {
      resolveOlder({ connected: false });
    });
    expect(result.current.state).toBe('connected');
  });
});
