import { act, renderHook } from '@testing-library/react';
import {
  REMOTE_BRANCH_LOOKUP_DEBOUNCE_MS,
  looksLikeRemoteUrl,
  remoteLookupBlocksSubmit,
  useRemoteBranchLookup,
} from '@/hooks/use-remote-branch-lookup';
import { ApiError } from '@/lib/api/transport';
import type { GitProvider } from '@asciidocollab/shared';

const mockListRemoteBranches = jest.fn();

jest.mock('@/lib/api/git', () => ({
  ...jest.requireActual('@/lib/api/git'),
  listRemoteBranches: (...parameters: unknown[]) => mockListRemoteBranches(...parameters),
}));

jest.useFakeTimers();

const URL_A = 'https://github.com/acme/handbook.git';
const URL_B = 'https://github.com/acme/other.git';
const LISTING = { defaultBranch: 'main', branches: ['develop', 'main'] };

/** Lets the debounce elapse and every settled promise flush into state. */
async function elapse(ms = REMOTE_BRANCH_LOOKUP_DEBOUNCE_MS) {
  await act(async () => {
    jest.advanceTimersByTime(ms);
  });
}

/** What the form hands the hook: the typed remote, token, selected provider and optional username. */
interface LookupInput {
  remoteUrl: string;
  token: string;
  provider?: GitProvider;
  tokenKind?: string;
  accountUsername?: string;
}

function renderLookup(initial: LookupInput, onLoaded = jest.fn()) {
  const view = renderHook((properties: LookupInput) =>
    useRemoteBranchLookup(
      {
        remoteUrl: properties.remoteUrl,
        token: properties.token,
        provider: properties.provider ?? 'github',
        tokenKind: properties.tokenKind ?? 'personal',
        accountUsername: properties.accountUsername ?? '',
      },
      { onLoaded },
    ),
  { initialProps: initial });
  return { ...view, onLoaded };
}

beforeEach(() => {
  jest.clearAllMocks();
  mockListRemoteBranches.mockResolvedValue(LISTING);
});

afterEach(() => {
  jest.clearAllTimers();
});

describe('looksLikeRemoteUrl', () => {
  it.each([
    ['https://github.com/acme/handbook.git', true],
    ['http://git.example.com/team/repo', false],
    ['http://127.0.0.1:4120/handbook.git', true],
    ['git@github.com:acme/handbook.git', true],
    ['https://github.com', false],
    ['https://github.com/', false],
    ['github.com/acme/handbook', false],
    ['https://github.com/acme/repo.git; rm -rf /', false],
    ['', false],
  ])('judges %p as %p', (url, expected) => {
    expect(looksLikeRemoteUrl(url)).toBe(expected);
  });
});

describe('useRemoteBranchLookup', () => {
  it('stays idle and asks nothing while the URL or the token is missing', async () => {
    const { result } = renderLookup({ remoteUrl: URL_A, token: '' });
    await elapse(5000);

    expect(result.current.lookup).toEqual({ status: 'idle' });
    expect(mockListRemoteBranches).not.toHaveBeenCalled();
  });

  it('stays idle for a URL that does not look like a remote yet', async () => {
    renderLookup({ remoteUrl: 'https://github.co', token: 'ghp_x' });
    await elapse(5000);

    expect(mockListRemoteBranches).not.toHaveBeenCalled();
  });

  it('waits for typing to pause before looking the branches up, then reports them', async () => {
    const { result, onLoaded } = renderLookup({ remoteUrl: URL_A, token: 'ghp_x' });

    await elapse(REMOTE_BRANCH_LOOKUP_DEBOUNCE_MS - 1);
    expect(mockListRemoteBranches).not.toHaveBeenCalled();

    await elapse(1);
    expect(mockListRemoteBranches).toHaveBeenCalledTimes(1);
    expect(mockListRemoteBranches).toHaveBeenCalledWith({ provider: 'github', remoteUrl: URL_A, token: 'ghp_x' }, expect.any(AbortSignal));
    expect(result.current.lookup).toEqual({ status: 'loaded', defaultBranch: 'main', branches: ['develop', 'main'] });
    expect(onLoaded).toHaveBeenCalledWith(LISTING);
  });

  it('trims the URL it looks up', async () => {
    renderLookup({ remoteUrl: `  ${URL_A}  `, token: 'ghp_x' });
    await elapse();

    expect(mockListRemoteBranches).toHaveBeenCalledWith({ provider: 'github', remoteUrl: URL_A, token: 'ghp_x' }, expect.any(AbortSignal));
  });

  it('restarts the wait on every keystroke, so only the settled input is looked up', async () => {
    const { rerender } = renderLookup({ remoteUrl: URL_A, token: 'ghp_' });
    await elapse(300);
    rerender({ remoteUrl: URL_A, token: 'ghp_x' });
    await elapse(300);
    rerender({ remoteUrl: URL_A, token: 'ghp_xy' });
    await elapse();

    expect(mockListRemoteBranches).toHaveBeenCalledTimes(1);
    expect(mockListRemoteBranches).toHaveBeenCalledWith({ provider: 'github', remoteUrl: URL_A, token: 'ghp_xy' }, expect.any(AbortSignal));
  });

  it('sends the selected provider and the trimmed account username of a provider that takes one', async () => {
    renderLookup({ remoteUrl: 'https://bitbucket.example.com/scm/docs/handbook.git', token: 'dc_x', provider: 'bitbucket-datacenter', accountUsername: ' jsmith ' });
    await elapse();

    expect(mockListRemoteBranches).toHaveBeenCalledWith(
      { provider: 'bitbucket-datacenter', remoteUrl: 'https://bitbucket.example.com/scm/docs/handbook.git', token: 'dc_x', accountUsername: 'jsmith' },
      expect.any(AbortSignal),
    );
  });

  it('leaves out a username the selected provider does not take', async () => {
    renderLookup({ remoteUrl: URL_A, token: 'ghp_x', provider: 'bitbucket', accountUsername: 'jsmith' });
    await elapse();

    expect(mockListRemoteBranches).toHaveBeenCalledWith(
      { provider: 'bitbucket', remoteUrl: URL_A, token: 'ghp_x' },
      expect.any(AbortSignal),
    );
  });

  it('looks up again when the provider, the token type or the username changes, since each changes who git signs in as', async () => {
    const dataCenterUrl = 'https://bitbucket.example.com/scm/docs/handbook.git';
    const { rerender } = renderLookup({ remoteUrl: dataCenterUrl, token: 'dc_x', provider: 'bitbucket-datacenter', tokenKind: 'project' });
    await elapse();
    rerender({ remoteUrl: dataCenterUrl, token: 'dc_x', provider: 'bitbucket-datacenter', tokenKind: 'personal', accountUsername: 'jsmith' });
    await elapse();
    rerender({ remoteUrl: dataCenterUrl, token: 'dc_x', provider: 'bitbucket', accountUsername: 'jsmith' });
    await elapse();

    expect(mockListRemoteBranches).toHaveBeenCalledTimes(3);
    expect(mockListRemoteBranches.mock.calls.map((call) => call[0])).toEqual([
      { provider: 'bitbucket-datacenter', remoteUrl: dataCenterUrl, token: 'dc_x' },
      { provider: 'bitbucket-datacenter', remoteUrl: dataCenterUrl, token: 'dc_x', accountUsername: 'jsmith' },
      { provider: 'bitbucket', remoteUrl: dataCenterUrl, token: 'dc_x' },
    ]);
  });

  it('waits for the username a personal Data Center token requires before checking anything', async () => {
    const { result } = renderLookup({
      remoteUrl: 'https://bitbucket.example.com/scm/docs/handbook.git',
      token: 'dc_x',
      provider: 'bitbucket-datacenter',
      tokenKind: 'personal',
    });
    await elapse();

    expect(mockListRemoteBranches).not.toHaveBeenCalled();
    expect(result.current.lookup).toEqual({ status: 'idle' });
  });

  it('checks nothing for a Data Center URL that is not a clone URL, since the server could not be read from it', async () => {
    renderLookup({
      remoteUrl: 'https://bitbucket.example.com/projects/DOCS/repos/handbook',
      token: 'dc_x',
      provider: 'bitbucket-datacenter',
      tokenKind: 'project',
    });
    await elapse();

    expect(mockListRemoteBranches).not.toHaveBeenCalled();
  });

  it('shows loading while the lookup is in flight', async () => {
    mockListRemoteBranches.mockReturnValue(new Promise(() => undefined));
    const { result } = renderLookup({ remoteUrl: URL_A, token: 'ghp_x' });
    await elapse();

    expect(result.current.lookup).toEqual({ status: 'loading' });
  });

  it('aborts an in-flight lookup when the inputs change and never shows its stale result', async () => {
    let resolveFirst: ((value: unknown) => void) | undefined;
    mockListRemoteBranches.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveFirst = resolve;
      }),
    );
    const { result, rerender, onLoaded } = renderLookup({ remoteUrl: URL_A, token: 'ghp_x' });
    await elapse();
    const firstSignal: AbortSignal = mockListRemoteBranches.mock.calls[0][1];

    mockListRemoteBranches.mockResolvedValueOnce({ defaultBranch: 'trunk', branches: ['trunk'] });
    rerender({ remoteUrl: URL_B, token: 'ghp_x' });
    expect(firstSignal.aborted).toBe(true);
    expect(result.current.lookup).toEqual({ status: 'idle' });

    await act(async () => {
      resolveFirst?.(LISTING);
    });
    expect(result.current.lookup).toEqual({ status: 'idle' });

    await elapse();
    expect(result.current.lookup).toEqual({ status: 'loaded', defaultBranch: 'trunk', branches: ['trunk'] });
    expect(onLoaded).toHaveBeenCalledTimes(1);
    expect(onLoaded).toHaveBeenCalledWith({ defaultBranch: 'trunk', branches: ['trunk'] });
  });

  it('reports a typed refusal as a failure carrying the error', async () => {
    const refusal = new ApiError(401, 'authentication_failed', 'nope');
    mockListRemoteBranches.mockRejectedValue(refusal);
    const { result, onLoaded } = renderLookup({ remoteUrl: URL_A, token: 'bad' });
    await elapse();

    expect(result.current.lookup).toEqual({ status: 'failed', error: refusal });
    expect(onLoaded).not.toHaveBeenCalled();
  });

  it('reports a network failure as a failure, not stuck loading', async () => {
    const networkError = new TypeError('Failed to fetch');
    mockListRemoteBranches.mockRejectedValue(networkError);
    const { result } = renderLookup({ remoteUrl: URL_A, token: 'ghp_x' });
    await elapse();

    expect(result.current.lookup).toEqual({ status: 'failed', error: networkError });
  });

  it('looks up at once when asked, without waiting out the pause', async () => {
    const { result } = renderLookup({ remoteUrl: URL_A, token: 'ghp_x' });

    await act(async () => {
      result.current.lookUpNow();
    });

    expect(mockListRemoteBranches).toHaveBeenCalledTimes(1);
    await elapse();
    expect(mockListRemoteBranches).toHaveBeenCalledTimes(1);
  });

  it('does not repeat a lookup already made for the same input', async () => {
    const { result } = renderLookup({ remoteUrl: URL_A, token: 'ghp_x' });
    await elapse();

    await act(async () => {
      result.current.lookUpNow();
    });

    expect(mockListRemoteBranches).toHaveBeenCalledTimes(1);
  });

  it('ignores an immediate lookup request while the input is incomplete', async () => {
    const { result } = renderLookup({ remoteUrl: URL_A, token: '' });

    await act(async () => {
      result.current.lookUpNow();
    });

    expect(mockListRemoteBranches).not.toHaveBeenCalled();
  });

  it('lets a submit wait for the check in flight and act on its answer', async () => {
    let resolveLookup: ((value: unknown) => void) | undefined;
    mockListRemoteBranches.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveLookup = resolve;
      }),
    );
    const { result } = renderLookup({ remoteUrl: URL_A, token: 'ghp_x' });
    await elapse();

    let settled: unknown;
    await act(async () => {
      const pending = result.current.settle();
      resolveLookup?.(LISTING);
      settled = await pending;
    });

    expect(settled).toEqual({ status: 'loaded', defaultBranch: 'main', branches: ['develop', 'main'] });
  });

  it('starts the pending check at once when a submit asks before the pause ends', async () => {
    const refusal = new ApiError(401, 'authentication_failed', 'nope');
    mockListRemoteBranches.mockRejectedValue(refusal);
    const { result } = renderLookup({ remoteUrl: URL_A, token: 'bad' });

    let settled: unknown;
    await act(async () => {
      settled = await result.current.settle();
    });

    expect(mockListRemoteBranches).toHaveBeenCalledTimes(1);
    expect(settled).toEqual({ status: 'failed', error: refusal });
  });

  it('answers a submit at once with the check already made for this input', async () => {
    const { result } = renderLookup({ remoteUrl: URL_A, token: 'ghp_x' });
    await elapse();

    let settled: unknown;
    await act(async () => {
      settled = await result.current.settle();
    });

    expect(mockListRemoteBranches).toHaveBeenCalledTimes(1);
    expect(settled).toEqual({ status: 'loaded', defaultBranch: 'main', branches: ['develop', 'main'] });
  });

  it('answers a submit with idle when there is nothing to check', async () => {
    const { result } = renderLookup({ remoteUrl: URL_A, token: '' });

    let settled: unknown;
    await act(async () => {
      settled = await result.current.settle();
    });

    expect(settled).toEqual({ status: 'idle' });
  });

  it('aborts the in-flight lookup on unmount', async () => {
    mockListRemoteBranches.mockReturnValue(new Promise(() => undefined));
    const { unmount } = renderLookup({ remoteUrl: URL_A, token: 'ghp_x' });
    await elapse();
    const signal: AbortSignal = mockListRemoteBranches.mock.calls[0][1];

    unmount();

    expect(signal.aborted).toBe(true);
  });
});

describe('remoteLookupBlocksSubmit', () => {
  test('never holds the submit while the check is in flight: the submit waits for it instead', () => {
    expect(remoteLookupBlocksSubmit({ status: 'loading' })).toBe(false);
  });

  test('leaves the submit alone before any check and after a successful one', () => {
    expect(remoteLookupBlocksSubmit({ status: 'idle' })).toBe(false);
    expect(remoteLookupBlocksSubmit({ status: 'loaded', defaultBranch: 'main', branches: ['main'] })).toBe(false);
  });

  test.each([
    'authentication_failed',
    'remote_access_denied',
    'remote_repository_not_found',
    'remote_host_not_allowed',
    'remote_host_private_address',
    'remote_address_not_permitted',
    'not_bitbucket_datacenter_server',
    'datacenter_servers_disabled',
  ])(
    'holds the submit after the check refused the input with %s',
    (code) => {
      expect(remoteLookupBlocksSubmit({ status: 'failed', error: new ApiError(422, code, 'refused') })).toBe(true);
    },
  );

  test.each([
    ['a network failure', new TypeError('Failed to fetch')],
    ['an unavailable git service', new ApiError(503, 'git_worker_unavailable', 'down')],
    ['a rate limit', new ApiError(429, 'RATE_LIMITED', 'slow down')],
    ['an unreachable remote', new ApiError(422, 'repository_unreachable', 'timeout')],
    ['an unrecognised refusal', new ApiError(500, 'UNKNOWN_ERROR', 'boom')],
  ])('does not hold the submit after %s, which says nothing about the input', (_label, error) => {
    expect(remoteLookupBlocksSubmit({ status: 'failed', error })).toBe(false);
  });
});
