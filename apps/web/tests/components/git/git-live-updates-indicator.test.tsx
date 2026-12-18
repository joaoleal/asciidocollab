import { act, render, screen } from '@testing-library/react';
import {
  GitLiveUpdatesIndicator,
  LIVE_UPDATES_PENDING_PATIENCE_MS,
  LIVE_UPDATES_PENDING_POLL_MS,
  LIVE_UPDATES_PENDING_SLOW_POLL_MS,
} from '@/components/git/git-live-updates-indicator';
import type { GitLiveUpdatesDto } from '@asciidocollab/shared';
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

/** A complete answer: deliveries arriving for a webhook, nothing more for polling, unless overridden. */
function liveUpdates(
  answer: Pick<GitLiveUpdatesDto, 'mode' | 'reason' | 'provider'> & Partial<GitLiveUpdatesDto>,
): GitLiveUpdatesDto {
  return {
    delivery: answer.mode === 'webhook' ? 'arriving' : null,
    failureDetail: null,
    lastDeliveryAt: null,
    ...answer,
  };
}

beforeEach(() => {
  mockGetGitLiveUpdates.mockReset();
  mockGetOAuthProviders.mockReset();
  mockGetOAuthProviders.mockResolvedValue({ providers: [] });
});

const RECONNECT_HINT = /reconnect with gitlab sign-in/i;

describe('GitLiveUpdatesIndicator', () => {
  it('says changes arrive instantly when the provider webhook is registered', async () => {
    mockGetGitLiveUpdates.mockResolvedValue(liveUpdates({ mode: 'webhook', reason: null, provider: 'github' }));

    render(<GitLiveUpdatesIndicator projectId={PROJECT_ID} />);

    expect(await screen.findByText(/instant/i)).toBeInTheDocument();
    expect(mockGetGitLiveUpdates).toHaveBeenCalledWith(PROJECT_ID);
  });

  it.each([
    ['a registered webhook', liveUpdates({ mode: 'webhook', reason: null, provider: 'github' }), true],
    ['polling', liveUpdates({ mode: 'polling', reason: 'webhooks_disabled', provider: 'github' }), false],
  ])('tells the page whether a webhook is registered for %s', async (_case, answer, registered) => {
    mockGetGitLiveUpdates.mockResolvedValue(answer);
    const onWebhookRegisteredChange = jest.fn();

    render(<GitLiveUpdatesIndicator projectId={PROJECT_ID} onWebhookRegisteredChange={onWebhookRegisteredChange} />);

    expect(await screen.findByText(/arrive instantly|checked periodically/i)).toBeInTheDocument();
    expect(onWebhookRegisteredChange).toHaveBeenLastCalledWith(registered);
  });

  it('tells the page nothing while the answer is unknown', async () => {
    mockGetGitLiveUpdates.mockRejectedValue(new Error('offline'));
    const onWebhookRegisteredChange = jest.fn();

    render(<GitLiveUpdatesIndicator projectId={PROJECT_ID} onWebhookRegisteredChange={onWebhookRegisteredChange} />);

    expect(await screen.findByText(/unavailable/i)).toBeInTheDocument();
    expect(onWebhookRegisteredChange).not.toHaveBeenCalled();
  });

  it('names when the last delivery arrived', async () => {
    const lastDeliveryAt = '2026-12-01T10:00:00.000Z';
    mockGetGitLiveUpdates.mockResolvedValue(liveUpdates({ mode: 'webhook', reason: null, provider: 'github', lastDeliveryAt }));

    render(<GitLiveUpdatesIndicator projectId={PROJECT_ID} />);

    const expected = `Last delivery: ${new Date(lastDeliveryAt).toLocaleString()}.`;
    expect(await screen.findByText((_content, element) => element?.tagName === 'P' && (element.textContent ?? '').endsWith(expected))).toBeInTheDocument();
  });

  it('does not call a registered webhook instant until its first delivery arrives', async () => {
    mockGetGitLiveUpdates.mockResolvedValue(liveUpdates({ mode: 'webhook', reason: null, provider: 'bitbucket', delivery: 'awaiting_first' }));

    render(<GitLiveUpdatesIndicator projectId={PROJECT_ID} />);

    expect(await screen.findByText(/webhook registered — waiting for its first delivery/i)).toBeInTheDocument();
    expect(screen.queryByText(/arrive instantly/i)).not.toBeInTheDocument();
  });

  it('says updates arrive by periodic check once a remote change came without its delivery', async () => {
    mockGetGitLiveUpdates.mockResolvedValue(liveUpdates({ mode: 'webhook', reason: null, provider: 'bitbucket', delivery: 'missed' }));

    render(<GitLiveUpdatesIndicator projectId={PROJECT_ID} />);

    expect(await screen.findByText(/without its delivery, so updates arrive by periodic check/i)).toBeInTheDocument();
    expect(screen.queryByText(/arrive instantly/i)).not.toBeInTheDocument();
  });

  it("shows the provider's own explanation of a refused registration", async () => {
    mockGetGitLiveUpdates.mockResolvedValue(
      liveUpdates({
        mode: 'polling',
        reason: 'provider_rejected',
        provider: 'bitbucket',
        failureDetail: 'Not an allowed webhook destination: URL resolution failed',
      }),
    );

    render(<GitLiveUpdatesIndicator projectId={PROJECT_ID} />);

    expect(await screen.findByText(/rejected the webhook registration/i)).toBeInTheDocument();
    expect(screen.getByText('The provider said: “Not an allowed webhook destination: URL resolution failed”')).toBeInTheDocument();
  });

  it('explains which permission is missing, in the provider’s own terms, when registration was refused', async () => {
    mockGetGitLiveUpdates.mockResolvedValue(liveUpdates({ mode: 'polling', reason: 'insufficient_permission', provider: 'gitlab' }));

    render(<GitLiveUpdatesIndicator projectId={PROJECT_ID} />);

    expect(await screen.findByText(/checked periodically/i)).toBeInTheDocument();
    expect(screen.getByText(GIT_PROVIDER_DESCRIPTORS.gitlab.webhookPermissionHint)).toBeInTheDocument();
  });

  it('suggests reconnecting through sign-in when the server offers it for the provider, since older sign-ins did not grant webhook access', async () => {
    mockGetGitLiveUpdates.mockResolvedValue(liveUpdates({ mode: 'polling', reason: 'insufficient_permission', provider: 'gitlab' }));
    mockGetOAuthProviders.mockResolvedValue({ providers: ['github', 'gitlab'] });

    render(<GitLiveUpdatesIndicator projectId={PROJECT_ID} />);

    expect(await screen.findByText(RECONNECT_HINT)).toBeInTheDocument();
    expect(screen.getByText(GIT_PROVIDER_DESCRIPTORS.gitlab.webhookPermissionHint)).toBeInTheDocument();
  });

  it('does not suggest sign-in when this server has no guided sign-in for the provider', async () => {
    mockGetGitLiveUpdates.mockResolvedValue(liveUpdates({ mode: 'polling', reason: 'insufficient_permission', provider: 'gitlab' }));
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
    mockGetGitLiveUpdates.mockResolvedValue(liveUpdates({ mode: 'polling', reason: 'insufficient_permission', provider: 'gitlab' }));
    arrange();

    render(<GitLiveUpdatesIndicator projectId={PROJECT_ID} />);

    expect(await screen.findByText(GIT_PROVIDER_DESCRIPTORS.gitlab.webhookPermissionHint)).toBeInTheDocument();
    await act(async () => undefined);
    expect(mockGetOAuthProviders).toHaveBeenCalled();
    expect(screen.queryByText(RECONNECT_HINT)).not.toBeInTheDocument();
  });

  it('does not suggest sign-in for a reason a new permission would not fix', async () => {
    mockGetGitLiveUpdates.mockResolvedValue(liveUpdates({ mode: 'polling', reason: 'provider_unreachable', provider: 'gitlab' }));
    mockGetOAuthProviders.mockResolvedValue({ providers: ['gitlab'] });

    render(<GitLiveUpdatesIndicator projectId={PROJECT_ID} />);

    expect(await screen.findByText(/could not be reached/i)).toBeInTheDocument();
    await act(async () => undefined);
    expect(screen.queryByText(RECONNECT_HINT)).not.toBeInTheDocument();
  });

  it('says setup is still in progress while registration is pending', async () => {
    mockGetGitLiveUpdates.mockResolvedValue(liveUpdates({ mode: 'polling', reason: 'pending', provider: 'github' }));

    render(<GitLiveUpdatesIndicator projectId={PROJECT_ID} />);

    expect(await screen.findByText(/setting up/i)).toBeInTheDocument();
    expect(screen.queryByText(GIT_PROVIDER_DESCRIPTORS.github.webhookPermissionHint)).not.toBeInTheDocument();
  });

  it('says the server has webhooks turned off rather than blaming the token', async () => {
    mockGetGitLiveUpdates.mockResolvedValue(liveUpdates({ mode: 'polling', reason: 'webhooks_disabled', provider: 'github' }));

    render(<GitLiveUpdatesIndicator projectId={PROJECT_ID} />);

    expect(await screen.findByText(/not enabled on this server/i)).toBeInTheDocument();
    expect(screen.queryByText(GIT_PROVIDER_DESCRIPTORS.github.webhookPermissionHint)).not.toBeInTheDocument();
  });

  it('says the webhook was deleted on the provider and is being set up again, without blaming the token', async () => {
    mockGetGitLiveUpdates.mockResolvedValue(liveUpdates({ mode: 'polling', reason: 'hook_missing', provider: 'github' }));

    render(<GitLiveUpdatesIndicator projectId={PROJECT_ID} />);

    expect(await screen.findByText(/deleted on the provider.*set up again/i)).toBeInTheDocument();
    expect(screen.queryByText(GIT_PROVIDER_DESCRIPTORS.github.webhookPermissionHint)).not.toBeInTheDocument();
  });

  it('says why no webhook was added to a repository with too many to check', async () => {
    mockGetGitLiveUpdates.mockResolvedValue(liveUpdates({ mode: 'polling', reason: 'too_many_hooks', provider: 'github' }));

    render(<GitLiveUpdatesIndicator projectId={PROJECT_ID} />);

    expect(await screen.findByText(/too many webhooks.*none was added/i)).toBeInTheDocument();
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

describe('GitLiveUpdatesIndicator while registration is pending', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it('reads again shortly after a "pending" answer and shows the settled reason without a reload', async () => {
    mockGetGitLiveUpdates
      .mockResolvedValueOnce(liveUpdates({ mode: 'polling', reason: 'pending', provider: 'github' }))
      .mockResolvedValue(liveUpdates({ mode: 'polling', reason: 'webhooks_disabled', provider: 'github' }));

    render(<GitLiveUpdatesIndicator projectId={PROJECT_ID} />);
    expect(await screen.findByText(/setting up instant updates/i)).toBeInTheDocument();

    await act(async () => {
      await jest.advanceTimersByTimeAsync(LIVE_UPDATES_PENDING_POLL_MS);
    });

    expect(screen.getByText(/instant updates are not enabled on this server/i)).toBeInTheDocument();
    expect(screen.queryByText(/setting up instant updates/i)).not.toBeInTheDocument();
    const reads = mockGetGitLiveUpdates.mock.calls.length;
    await act(async () => {
      await jest.advanceTimersByTimeAsync(LIVE_UPDATES_PENDING_POLL_MS * 5);
    });
    expect(mockGetGitLiveUpdates).toHaveBeenCalledTimes(reads);
  });

  it('reads again while a registered webhook waits for its first delivery, and says instant once one arrived', async () => {
    mockGetGitLiveUpdates
      .mockResolvedValueOnce(liveUpdates({ mode: 'webhook', reason: null, provider: 'github', delivery: 'awaiting_first' }))
      .mockResolvedValue(liveUpdates({ mode: 'webhook', reason: null, provider: 'github', delivery: 'arriving' }));

    render(<GitLiveUpdatesIndicator projectId={PROJECT_ID} />);
    expect(await screen.findByText(/waiting for its first delivery/i)).toBeInTheDocument();

    await act(async () => {
      await jest.advanceTimersByTimeAsync(LIVE_UPDATES_PENDING_POLL_MS);
    });

    expect(screen.getByText(/arrive instantly/i)).toBeInTheDocument();
  });

  it('keeps the last answer through a failed re-read', async () => {
    mockGetGitLiveUpdates
      .mockResolvedValueOnce(liveUpdates({ mode: 'polling', reason: 'pending', provider: 'github' }))
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockResolvedValue(liveUpdates({ mode: 'webhook', reason: null, provider: 'github' }));

    render(<GitLiveUpdatesIndicator projectId={PROJECT_ID} />);
    expect(await screen.findByText(/setting up instant updates/i)).toBeInTheDocument();

    await act(async () => {
      await jest.advanceTimersByTimeAsync(LIVE_UPDATES_PENDING_POLL_MS);
    });
    expect(screen.getByText(/setting up instant updates/i)).toBeInTheDocument();

    await act(async () => {
      await jest.advanceTimersByTimeAsync(LIVE_UPDATES_PENDING_POLL_MS);
    });
    expect(screen.getByText(/arrive instantly/i)).toBeInTheDocument();
  });

  it('stops claiming to set anything up once that is overdue, and still settles later without a reload', async () => {
    mockGetGitLiveUpdates.mockResolvedValue(liveUpdates({ mode: 'polling', reason: 'pending', provider: 'github' }));

    render(<GitLiveUpdatesIndicator projectId={PROJECT_ID} />);
    expect(await screen.findByText(/setting up instant updates/i)).toBeInTheDocument();

    await act(async () => {
      await jest.advanceTimersByTimeAsync(LIVE_UPDATES_PENDING_PATIENCE_MS + LIVE_UPDATES_PENDING_POLL_MS);
    });
    expect(screen.queryByText(/setting up/i)).not.toBeInTheDocument();
    expect(screen.getByText(/not set up yet/i)).toBeInTheDocument();

    // From here on it asks far less often…
    const reads = mockGetGitLiveUpdates.mock.calls.length;
    await act(async () => {
      await jest.advanceTimersByTimeAsync(LIVE_UPDATES_PENDING_SLOW_POLL_MS * 10);
    });
    expect(mockGetGitLiveUpdates.mock.calls.length - reads).toBeLessThanOrEqual(10);

    // …but never gives up, so a late answer still replaces the line.
    mockGetGitLiveUpdates.mockResolvedValue(liveUpdates({ mode: 'polling', reason: 'webhooks_disabled', provider: 'github' }));
    await act(async () => {
      await jest.advanceTimersByTimeAsync(LIVE_UPDATES_PENDING_SLOW_POLL_MS);
    });
    expect(screen.getByText(/instant updates are not enabled on this server/i)).toBeInTheDocument();
  });

  it('recovers from a failed first read on its own', async () => {
    mockGetGitLiveUpdates
      .mockRejectedValueOnce(new ApiError(500, 'INTERNAL_ERROR', 'An unexpected error occurred'))
      .mockResolvedValue(liveUpdates({ mode: 'polling', reason: 'webhooks_disabled', provider: 'github' }));

    render(<GitLiveUpdatesIndicator projectId={PROJECT_ID} />);
    expect(await screen.findByText(/live update status is unavailable/i)).toBeInTheDocument();

    await act(async () => {
      await jest.advanceTimersByTimeAsync(LIVE_UPDATES_PENDING_POLL_MS);
    });
    expect(screen.getByText(/instant updates are not enabled on this server/i)).toBeInTheDocument();
  });
});
