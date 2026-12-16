import { act, render, screen } from '@testing-library/react';
import { GitLiveUpdatesIndicator } from '@/components/git/git-live-updates-indicator';
import { ApiError } from '@/lib/api/transport';
import { GIT_PROVIDER_DESCRIPTORS } from '@/lib/git/git-provider-descriptors';

const mockGetGitLiveUpdates = jest.fn();
const mockGetOAuthProviders = jest.fn();

jest.mock('@/lib/api/git', () => ({
  ...jest.requireActual('@/lib/api/git'),
  getGitLiveUpdates: (...parameters: unknown[]) => mockGetGitLiveUpdates(...parameters),
  getOAuthProviders: (...parameters: unknown[]) => mockGetOAuthProviders(...parameters),
}));

const PROJECT_ID = 'proj-1';

beforeEach(() => {
  mockGetGitLiveUpdates.mockReset();
  mockGetOAuthProviders.mockReset();
  mockGetOAuthProviders.mockResolvedValue({ providers: [] });
});

const RECONNECT_HINT = /reconnect with gitlab sign-in/i;

describe('GitLiveUpdatesIndicator', () => {
  it('says changes arrive instantly when the provider webhook is registered', async () => {
    mockGetGitLiveUpdates.mockResolvedValue({ mode: 'webhook', reason: null, provider: 'github' });

    render(<GitLiveUpdatesIndicator projectId={PROJECT_ID} />);

    expect(await screen.findByText(/instant/i)).toBeInTheDocument();
    expect(mockGetGitLiveUpdates).toHaveBeenCalledWith(PROJECT_ID);
  });

  it('explains which permission is missing, in the provider’s own terms, when registration was refused', async () => {
    mockGetGitLiveUpdates.mockResolvedValue({ mode: 'polling', reason: 'insufficient_permission', provider: 'gitlab' });

    render(<GitLiveUpdatesIndicator projectId={PROJECT_ID} />);

    expect(await screen.findByText(/checked periodically/i)).toBeInTheDocument();
    expect(screen.getByText(GIT_PROVIDER_DESCRIPTORS.gitlab.webhookPermissionHint)).toBeInTheDocument();
  });

  it('suggests reconnecting through sign-in when the server offers it for the provider, since older sign-ins did not grant webhook access', async () => {
    mockGetGitLiveUpdates.mockResolvedValue({ mode: 'polling', reason: 'insufficient_permission', provider: 'gitlab' });
    mockGetOAuthProviders.mockResolvedValue({ providers: ['github', 'gitlab'] });

    render(<GitLiveUpdatesIndicator projectId={PROJECT_ID} />);

    expect(await screen.findByText(RECONNECT_HINT)).toBeInTheDocument();
    expect(screen.getByText(GIT_PROVIDER_DESCRIPTORS.gitlab.webhookPermissionHint)).toBeInTheDocument();
  });

  it('does not suggest sign-in when this server has no guided sign-in for the provider', async () => {
    mockGetGitLiveUpdates.mockResolvedValue({ mode: 'polling', reason: 'insufficient_permission', provider: 'gitlab' });
    mockGetOAuthProviders.mockResolvedValue({ providers: ['github'] });

    render(<GitLiveUpdatesIndicator projectId={PROJECT_ID} />);

    expect(await screen.findByText(GIT_PROVIDER_DESCRIPTORS.gitlab.webhookPermissionHint)).toBeInTheDocument();
    await act(async () => undefined);
    expect(mockGetOAuthProviders).toHaveBeenCalled();
    expect(screen.queryByText(RECONNECT_HINT)).not.toBeInTheDocument();
  });

  it.each([
    ['answers with an error', () => mockGetOAuthProviders.mockRejectedValue(new ApiError(500, 'INTERNAL_ERROR', 'An unexpected error occurred'))],
    ['fails on the network', () => mockGetOAuthProviders.mockRejectedValue(new TypeError('Failed to fetch'))],
  ])('still explains the refusal, without the sign-in suggestion, when the sign-in availability read %s', async (_label, arrange) => {
    mockGetGitLiveUpdates.mockResolvedValue({ mode: 'polling', reason: 'insufficient_permission', provider: 'gitlab' });
    arrange();

    render(<GitLiveUpdatesIndicator projectId={PROJECT_ID} />);

    expect(await screen.findByText(GIT_PROVIDER_DESCRIPTORS.gitlab.webhookPermissionHint)).toBeInTheDocument();
    await act(async () => undefined);
    expect(mockGetOAuthProviders).toHaveBeenCalled();
    expect(screen.queryByText(RECONNECT_HINT)).not.toBeInTheDocument();
  });

  it('does not suggest sign-in for a reason a new permission would not fix', async () => {
    mockGetGitLiveUpdates.mockResolvedValue({ mode: 'polling', reason: 'provider_unreachable', provider: 'gitlab' });
    mockGetOAuthProviders.mockResolvedValue({ providers: ['gitlab'] });

    render(<GitLiveUpdatesIndicator projectId={PROJECT_ID} />);

    expect(await screen.findByText(/could not be reached/i)).toBeInTheDocument();
    await act(async () => undefined);
    expect(screen.queryByText(RECONNECT_HINT)).not.toBeInTheDocument();
  });

  it('says setup is still in progress while registration is pending', async () => {
    mockGetGitLiveUpdates.mockResolvedValue({ mode: 'polling', reason: 'pending', provider: 'github' });

    render(<GitLiveUpdatesIndicator projectId={PROJECT_ID} />);

    expect(await screen.findByText(/setting up/i)).toBeInTheDocument();
    expect(screen.queryByText(GIT_PROVIDER_DESCRIPTORS.github.webhookPermissionHint)).not.toBeInTheDocument();
  });

  it('says the server has webhooks turned off rather than blaming the token', async () => {
    mockGetGitLiveUpdates.mockResolvedValue({ mode: 'polling', reason: 'webhooks_disabled', provider: 'github' });

    render(<GitLiveUpdatesIndicator projectId={PROJECT_ID} />);

    expect(await screen.findByText(/not enabled on this server/i)).toBeInTheDocument();
    expect(screen.queryByText(GIT_PROVIDER_DESCRIPTORS.github.webhookPermissionHint)).not.toBeInTheDocument();
  });

  it('shows an unavailable state, not a stuck loading line, when the server answers with an error', async () => {
    mockGetGitLiveUpdates.mockRejectedValue(new ApiError(500, 'INTERNAL_ERROR', 'An unexpected error occurred'));

    render(<GitLiveUpdatesIndicator projectId={PROJECT_ID} />);

    expect(await screen.findByText(/live update status is unavailable/i)).toBeInTheDocument();
    expect(screen.queryByText(/checking/i)).not.toBeInTheDocument();
  });

  it('shows an unavailable state, not a stuck loading line, when the request fails on the network', async () => {
    mockGetGitLiveUpdates.mockRejectedValue(new TypeError('Failed to fetch'));

    render(<GitLiveUpdatesIndicator projectId={PROJECT_ID} />);

    expect(await screen.findByText(/live update status is unavailable/i)).toBeInTheDocument();
    expect(screen.queryByText(/checking/i)).not.toBeInTheDocument();
  });

  it('says it is checking until the answer arrives', () => {
    mockGetGitLiveUpdates.mockReturnValue(new Promise(() => undefined));

    render(<GitLiveUpdatesIndicator projectId={PROJECT_ID} />);

    expect(screen.getByText(/checking/i)).toBeInTheDocument();
  });
});
