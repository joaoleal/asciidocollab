import { renderHook, waitFor } from '@testing-library/react';
import { useGitProviderAvailability } from '@/hooks/use-git-provider-availability';
import { getGitProviders } from '@/lib/api/git';
import { ApiError } from '@/lib/api/transport';

jest.mock('@/lib/api/git', () => ({
  ...jest.requireActual('@/lib/api/git'),
  getGitProviders: jest.fn(),
}));

const getGitProvidersMock = jest.mocked(getGitProviders);

describe('useGitProviderAvailability', () => {
  afterEach(() => jest.clearAllMocks());

  it('reports each provider as this server offers it', async () => {
    getGitProvidersMock.mockResolvedValue({
      providers: [
        { provider: 'github', available: true, reason: null },
        { provider: 'bitbucket-datacenter', available: false, reason: 'datacenter_servers_disabled' },
      ],
    });

    const { result } = renderHook(() => useGitProviderAvailability());

    await waitFor(() => expect(result.current['bitbucket-datacenter']?.available).toBe(false));
    expect(result.current['bitbucket-datacenter']?.reason).toBe('datacenter_servers_disabled');
    expect(result.current.github?.available).toBe(true);
  });

  it('offers every provider while the answer is pending, so nothing flickers off', () => {
    getGitProvidersMock.mockReturnValue(new Promise(() => {}));
    const { result } = renderHook(() => useGitProviderAvailability());
    expect(result.current).toEqual({});
  });

  it('offers every provider when the server refuses to say, leaving the decision to the connect itself', async () => {
    getGitProvidersMock.mockRejectedValue(new ApiError(500, 'internal_error', 'Internal error'));
    const { result } = renderHook(() => useGitProviderAvailability());
    await waitFor(() => expect(getGitProvidersMock).toHaveBeenCalled());
    await Promise.resolve();
    expect(result.current).toEqual({});
  });

  it('offers every provider when the request never reaches the server', async () => {
    getGitProvidersMock.mockRejectedValue(new TypeError('Failed to fetch'));
    const { result } = renderHook(() => useGitProviderAvailability());
    await waitFor(() => expect(getGitProvidersMock).toHaveBeenCalled());
    await Promise.resolve();
    expect(result.current).toEqual({});
  });
});
