import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { RepositorySection } from '@/components/git/repository-section';
import { ApiError } from '@/lib/api/transport';
import { DISCONNECT_REMOVES_WEBHOOK } from '@/components/git/repository-disconnect-dialog';
import { ROTATE_KEEPS_WEBHOOK } from '@/components/git/repository-rotate-dialog';
import { pickOption } from '../../helpers/select';
import { useFileTreeEvents, type ProjectEventHandlers } from '@/hooks/use-file-tree-events';

const mockConnectRepository = jest.fn();
const mockInitializeRepository = jest.fn();
const mockDisconnectRepository = jest.fn();
const mockRotateGitCredential = jest.fn();
const mockGetGitOperation = jest.fn();
const mockGetOAuthProviders = jest.fn();
const mockGetGitProviders = jest.fn();
const mockStartGitOAuth = jest.fn();
const mockNavigateTo = jest.fn();
const mockGetGitLiveUpdates = jest.fn();
const mockReattachRepository = jest.fn();

jest.mock('@/hooks/use-file-tree-events', () => ({ useFileTreeEvents: jest.fn() }));

/** The project-event handlers the section registered last for its project. */
function sectionEventHandlers(): ProjectEventHandlers {
  const call = jest.mocked(useFileTreeEvents).mock.calls.findLast(([projectId]) => projectId === PROJECT_ID);
  return call?.[1] ?? {};
}

jest.mock('@/lib/navigate', () => ({
  navigateTo: (...parameters: unknown[]) => mockNavigateTo(...parameters),
}));

/** The visibility seam every dialog this section hosts exposes back to it. */
interface HostedDialogSeam {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

/** Each hosted dialog's latest visibility seam, keyed by which action it belongs to. */
const mockHostedDialogs = new Map<string, HostedDialogSeam>();

// The hosted dialogs are wrapped rather than replaced, so this file still exercises them end to end
// while their `onOpenChange` seams stay reachable — none of them ever asks to *open*, so that half
// of each seam has to be driven directly.
jest.mock('@/components/git/repository-connect-dialog', () => {
  const actual = jest.requireActual('@/components/git/repository-connect-dialog');
  const react = jest.requireActual('react');
  return {
    ...actual,
    ConnectOrInitializeDialog: (properties: HostedDialogSeam & { mode: string }) => {
      mockHostedDialogs.set(properties.mode, properties);
      return react.createElement(actual.ConnectOrInitializeDialog, properties);
    },
  };
});

jest.mock('@/components/git/repository-rotate-dialog', () => {
  const actual = jest.requireActual('@/components/git/repository-rotate-dialog');
  const react = jest.requireActual('react');
  return {
    ...actual,
    RotateCredentialDialog: (properties: HostedDialogSeam) => {
      mockHostedDialogs.set('rotate', properties);
      return react.createElement(actual.RotateCredentialDialog, properties);
    },
  };
});

jest.mock('@/components/git/repository-disconnect-dialog', () => {
  const actual = jest.requireActual('@/components/git/repository-disconnect-dialog');
  const react = jest.requireActual('react');
  return {
    ...actual,
    DisconnectDialog: (properties: HostedDialogSeam) => {
      mockHostedDialogs.set('disconnect', properties);
      return react.createElement(actual.DisconnectDialog, properties);
    },
  };
});

jest.mock('@/lib/api/git', () => ({
  ...jest.requireActual('@/lib/api/git'),
  connectRepository: (...parameters: unknown[]) => mockConnectRepository(...parameters),
  initializeRepository: (...parameters: unknown[]) => mockInitializeRepository(...parameters),
  disconnectRepository: (...parameters: unknown[]) => mockDisconnectRepository(...parameters),
  rotateGitCredential: (...parameters: unknown[]) => mockRotateGitCredential(...parameters),
  getGitOperation: (...parameters: unknown[]) => mockGetGitOperation(...parameters),
  getOAuthProviders: (...parameters: unknown[]) => mockGetOAuthProviders(...parameters),
  getGitProviders: (...parameters: unknown[]) => mockGetGitProviders(...parameters),
  startGitOAuth: (...parameters: unknown[]) => mockStartGitOAuth(...parameters),
  getGitLiveUpdates: (...parameters: unknown[]) => mockGetGitLiveUpdates(...parameters),
  reattachRepository: (...parameters: unknown[]) => mockReattachRepository(...parameters),
}));

const mockRefetch = jest.fn();

interface FakeGitStatus {
  branch: string;
  syncStatus: string;
  provider?: string;
  ahead: number;
  behind: number;
  lastSyncAt: string | null;
}

/** Mutable stand-in for `useGitStatus`'s result — mutated per test rather than re-rendered. */
const gitStatus: {
  status: FakeGitStatus | null;
  connected: boolean;
  loading: boolean;
  error: string | null;
  needsReattach: boolean;
  refetch: typeof mockRefetch;
} = {
  status: null,
  connected: false,
  loading: false,
  error: null,
  needsReattach: false,
  refetch: mockRefetch,
};

jest.mock('@/hooks/use-git-status', () => ({
  useGitStatus: () => gitStatus,
}));

const mockRefetchConnection = jest.fn();

/** Placeholder for a deferred answer's handle before its promise executor assigns the real one. */
const ignoreAnswer = (_state: string) => undefined;

/** The connected remote the connection read reports while `gitStatus.connected` is true. */
const gitConnection: {
  loading: boolean;
  connection: {
    connected: true;
    provider: string;
    remoteUrl: string;
    currentBranch: string;
    defaultBranch: string;
    connectedAt: string;
  } | null;
} = { loading: false, connection: null };

// The connection read follows the status stand-in: connected exactly when it says so.
jest.mock('@/hooks/use-git-connection', () => ({
  useGitConnection: () => {
    let state = gitStatus.connected ? 'connected' : 'not-connected';
    if (gitConnection.loading) state = 'loading';
    return {
      state,
      connection: gitStatus.connected ? gitConnection.connection : null,
      readRepository: state === 'connected',
      refetch: mockRefetchConnection,
    };
  },
}));

jest.useFakeTimers();

const PROJECT_ID = 'proj-1';

function renderSection() {
  return render(<RepositorySection projectId={PROJECT_ID} />);
}

const remoteUrlField = () => screen.getByLabelText(/remote url/i);
const tokenField = () => screen.getByLabelText(/^access token$/i);

/** Fills the shared connect/initialize form with a valid remote URL and token. */
function fillValidForm() {
  fireEvent.change(remoteUrlField(), { target: { value: 'https://github.com/acme/handbook.git' } });
  fireEvent.change(tokenField(), { target: { value: 'ghp_super_secret_token' } });
}

beforeEach(() => {
  jest.clearAllMocks();
  mockHostedDialogs.clear();
  gitStatus.status = null;
  gitStatus.connected = false;
  gitStatus.loading = false;
  gitStatus.error = null;
  gitStatus.needsReattach = false;
  gitConnection.loading = false;
  gitConnection.connection = null;
  // The connection read finds a repository unless a test says otherwise, as it does after a connect.
  mockRefetchConnection.mockResolvedValue('connected');
  mockConnectRepository.mockResolvedValue({ repository: {} });
  mockInitializeRepository.mockResolvedValue({ operationId: 'op1', projectId: PROJECT_ID });
  mockDisconnectRepository.mockResolvedValue({ ok: true });
  mockRotateGitCredential.mockResolvedValue({ tokenHint: '…a1b2' });
  mockGetGitOperation.mockResolvedValue({ id: 'op1', kind: 'INITIALIZE', state: 'QUEUED', progress: 0, errorCode: null, driftSummary: null });
  mockGetOAuthProviders.mockResolvedValue({ providers: [] });
  mockGetGitProviders.mockResolvedValue({ providers: [] });
  mockStartGitOAuth.mockResolvedValue({ authorizeUrl: 'https://github.com/login/oauth/authorize?mock=1' });
  mockGetGitLiveUpdates.mockResolvedValue({ mode: 'webhook', reason: null, delivery: 'arriving', failureDetail: null, lastDeliveryAt: null, provider: 'github' });
});

afterEach(() => {
  jest.clearAllTimers();
});

describe('RepositorySection — loading', () => {
  test('renders no actionable controls while loading', () => {
    gitStatus.loading = true;
    renderSection();
    expect(screen.queryByRole('button', { name: /connect to a remote/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /rotate credential/i })).not.toBeInTheDocument();
  });

  test('renders no actionable controls while the connection is still being read', () => {
    gitConnection.loading = true;
    renderSection();
    expect(screen.getByText(/loading repository connection/i)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /connect to a remote/i })).not.toBeInTheDocument();
  });
});

describe('RepositorySection — disconnected', () => {
  test('offers connect and initialize actions, but not rotate/disconnect', () => {
    renderSection();
    expect(screen.getByRole('button', { name: /connect to a remote/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /initialize & publish/i })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /rotate credential/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^disconnect$/i })).not.toBeInTheDocument();
  });

  test('connecting submits the form and reloads status on success', async () => {
    renderSection();
    fireEvent.click(screen.getByRole('button', { name: /connect to a remote/i }));
    fillValidForm();
    fireEvent.click(screen.getByRole('button', { name: /^connect$/i }));

    await waitFor(() =>
      expect(mockConnectRepository).toHaveBeenCalledWith(PROJECT_ID, {
        provider: 'github',
        remoteUrl: 'https://github.com/acme/handbook.git',
        token: 'ghp_super_secret_token',
        branch: undefined,
      }),
    );
    await waitFor(() => expect(mockRefetch).toHaveBeenCalled());
    expect(mockRefetchConnection).toHaveBeenCalled();
  });

  test('shows the mapped error for a non-owner connect attempt without reloading status', async () => {
    mockConnectRepository.mockRejectedValueOnce(new ApiError(403, 'insufficient_role', 'nope'));
    renderSection();
    fireEvent.click(screen.getByRole('button', { name: /connect to a remote/i }));
    fillValidForm();
    fireEvent.click(screen.getByRole('button', { name: /^connect$/i }));

    expect(await screen.findByRole('alert')).toHaveTextContent(/owner access to connect/i);
    expect(mockRefetch).not.toHaveBeenCalled();
  });

  test('asks to wait while the server is still connecting, and shows the connection once the project announces it', async () => {
    mockConnectRepository.mockRejectedValueOnce(new ApiError(409, 'connect_unfinished', 'still connecting'));
    renderSection();
    fireEvent.click(screen.getByRole('button', { name: /connect to a remote/i }));
    fillValidForm();
    fireEvent.click(screen.getByRole('button', { name: /^connect$/i }));

    expect(await screen.findByRole('alert')).toHaveTextContent(/still being connected/i);
    expect(mockRefetchConnection).not.toHaveBeenCalled();

    await act(async () => {
      sectionEventHandlers().onGitStateChanged?.({ type: 'git-state-changed' });
    });
    expect(mockRefetchConnection).toHaveBeenCalledTimes(1);
  });

  test('after a guided connect the server was still making, says so until the project announces the connection', async () => {
    const { rerender } = render(<RepositorySection projectId={PROJECT_ID} oauthReturn="pending" />);
    expect(screen.getByRole('status')).toHaveTextContent(/still being connected/i);

    await act(async () => {
      sectionEventHandlers().onGitStateChanged?.({ type: 'git-state-changed' });
    });
    expect(mockRefetchConnection).toHaveBeenCalledTimes(1);

    gitStatus.connected = true;
    rerender(<RepositorySection projectId={PROJECT_ID} oauthReturn="pending" />);
    expect(screen.queryByText(/still being connected/i)).not.toBeInTheDocument();
  });

  test('initializing starts the queued operation and clears the token', async () => {
    renderSection();
    fireEvent.click(screen.getByRole('button', { name: /initialize & publish/i }));
    fillValidForm();
    fireEvent.click(screen.getByRole('button', { name: /^initialize & publish$/i }));

    await waitFor(() =>
      expect(mockInitializeRepository).toHaveBeenCalledWith(PROJECT_ID, {
        provider: 'github',
        remoteUrl: 'https://github.com/acme/handbook.git',
        token: 'ghp_super_secret_token',
        branch: undefined,
      }),
    );
    await waitFor(() => expect(mockGetGitOperation).toHaveBeenCalledWith(PROJECT_ID, 'op1'));
    expect(screen.queryByDisplayValue('ghp_super_secret_token')).not.toBeInTheDocument();
  });

  test('polls to SUCCEEDED, then reloads status and closes', async () => {
    renderSection();
    fireEvent.click(screen.getByRole('button', { name: /initialize & publish/i }));
    fillValidForm();
    fireEvent.click(screen.getByRole('button', { name: /^initialize & publish$/i }));
    await waitFor(() => expect(mockGetGitOperation).toHaveBeenCalledTimes(1));

    mockGetGitOperation.mockResolvedValue({ id: 'op1', kind: 'INITIALIZE', state: 'SUCCEEDED', progress: 100, errorCode: null, driftSummary: null });
    await act(async () => {
      jest.advanceTimersByTime(1500);
    });

    await waitFor(() => expect(mockRefetch).toHaveBeenCalled());
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  test('shows the mapped terminal-failure message on FAILED without reloading status', async () => {
    renderSection();
    fireEvent.click(screen.getByRole('button', { name: /initialize & publish/i }));
    fillValidForm();
    fireEvent.click(screen.getByRole('button', { name: /^initialize & publish$/i }));
    await waitFor(() => expect(mockGetGitOperation).toHaveBeenCalledTimes(1));

    mockGetGitOperation.mockResolvedValue({
      id: 'op1',
      kind: 'INITIALIZE',
      state: 'FAILED',
      progress: 40,
      errorCode: 'authentication_failed',
    });
    await act(async () => {
      jest.advanceTimersByTime(1500);
    });

    expect(await screen.findByText(/token was rejected/i)).toBeInTheDocument();
    expect(mockRefetch).not.toHaveBeenCalled();
  });

  test('the connect dialog is not dismissed by Escape or an outside click', async () => {
    renderSection();
    fireEvent.click(screen.getByRole('button', { name: /connect to a remote/i }));
    await act(async () => {
      jest.advanceTimersByTime(0);
    });
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    fireEvent(document.body, new MouseEvent('pointerdown', { bubbles: true, cancelable: true }));
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });
});

describe('RepositorySection — guided OAuth connect', () => {
  test('the OAuth button is hidden while no provider has guided connect available', async () => {
    renderSection();
    fireEvent.click(screen.getByRole('button', { name: /connect to a remote/i }));
    // The guided connect is for a provider the user has chosen, or a URL has named.
    pickOption(screen.getByRole('combobox', { name: 'Provider' }), 'GitHub');
    await waitFor(() => expect(mockGetOAuthProviders).toHaveBeenCalled());
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: /connect with github/i })).not.toBeInTheDocument(),
    );
  });

  test('the OAuth button shows for the selected provider once it is reported available', async () => {
    mockGetOAuthProviders.mockResolvedValue({ providers: ['github'] });
    renderSection();
    fireEvent.click(screen.getByRole('button', { name: /connect to a remote/i }));
    // The guided connect is for a provider the user has chosen, or a URL has named.
    pickOption(screen.getByRole('combobox', { name: 'Provider' }), 'GitHub');

    expect(await screen.findByRole('button', { name: /connect with github/i })).toBeInTheDocument();
  });

  test('the OAuth button hides again after switching to a provider that is not available', async () => {
    mockGetOAuthProviders.mockResolvedValue({ providers: ['github'] });
    renderSection();
    fireEvent.click(screen.getByRole('button', { name: /connect to a remote/i }));
    // The guided connect is for a provider the user has chosen, or a URL has named.
    pickOption(screen.getByRole('combobox', { name: 'Provider' }), 'GitHub');
    await screen.findByRole('button', { name: /connect with github/i });

    pickOption(screen.getByRole('combobox', { name: 'Provider' }), 'GitLab');

    expect(screen.queryByRole('button', { name: /connect with/i })).not.toBeInTheDocument();
  });

  test('is disabled until a remote URL is entered, and needs no token', async () => {
    mockGetOAuthProviders.mockResolvedValue({ providers: ['github'] });
    renderSection();
    fireEvent.click(screen.getByRole('button', { name: /connect to a remote/i }));
    // The guided connect is for a provider the user has chosen, or a URL has named.
    pickOption(screen.getByRole('combobox', { name: 'Provider' }), 'GitHub');
    const oauthButton = await screen.findByRole('button', { name: /connect with github/i });
    expect(oauthButton).toBeDisabled();

    fireEvent.change(screen.getByLabelText(/remote url/i), {
      target: { value: 'https://github.com/acme/handbook.git' },
    });
    expect(oauthButton).toBeEnabled();
  });

  test('clicking posts the start endpoint with the entered remote/branch, then redirects the browser to the authorize URL', async () => {
    mockGetOAuthProviders.mockResolvedValue({ providers: ['github'] });
    renderSection();
    fireEvent.click(screen.getByRole('button', { name: /connect to a remote/i }));
    // The guided connect is for a provider the user has chosen, or a URL has named.
    pickOption(screen.getByRole('combobox', { name: 'Provider' }), 'GitHub');
    const oauthButton = await screen.findByRole('button', { name: /connect with github/i });
    fireEvent.change(screen.getByLabelText(/remote url/i), {
      target: { value: 'https://github.com/acme/handbook.git' },
    });
    fireEvent.change(screen.getByLabelText(/branch/i), { target: { value: 'develop' } });

    fireEvent.click(oauthButton);

    await waitFor(() =>
      expect(mockStartGitOAuth).toHaveBeenCalledWith(PROJECT_ID, 'github', {
        remoteUrl: 'https://github.com/acme/handbook.git',
        branch: 'develop',
      }),
    );
    await waitFor(() =>
      expect(mockNavigateTo).toHaveBeenCalledWith('https://github.com/login/oauth/authorize?mock=1'),
    );
  });

  test('shows the mapped error, and does not redirect, when the start request is refused', async () => {
    mockGetOAuthProviders.mockResolvedValue({ providers: ['github'] });
    mockStartGitOAuth.mockRejectedValueOnce(new ApiError(403, 'insufficient_role', 'nope'));
    renderSection();
    fireEvent.click(screen.getByRole('button', { name: /connect to a remote/i }));
    // The guided connect is for a provider the user has chosen, or a URL has named.
    pickOption(screen.getByRole('combobox', { name: 'Provider' }), 'GitHub');
    const oauthButton = await screen.findByRole('button', { name: /connect with github/i });
    fireEvent.change(screen.getByLabelText(/remote url/i), {
      target: { value: 'https://github.com/acme/handbook.git' },
    });

    fireEvent.click(oauthButton);

    expect(await screen.findByRole('alert')).toHaveTextContent(/owner access to connect/i);
    expect(mockNavigateTo).not.toHaveBeenCalled();
  });

  test('manual PAT entry still works when the OAuth button is shown', async () => {
    mockGetOAuthProviders.mockResolvedValue({ providers: ['github'] });
    renderSection();
    fireEvent.click(screen.getByRole('button', { name: /connect to a remote/i }));
    // The guided connect is for a provider the user has chosen, or a URL has named.
    pickOption(screen.getByRole('combobox', { name: 'Provider' }), 'GitHub');
    await screen.findByRole('button', { name: /connect with github/i });
    fillValidForm();

    fireEvent.click(screen.getByRole('button', { name: /^connect$/i }));

    await waitFor(() =>
      expect(mockConnectRepository).toHaveBeenCalledWith(PROJECT_ID, {
        provider: 'github',
        remoteUrl: 'https://github.com/acme/handbook.git',
        token: 'ghp_super_secret_token',
        branch: undefined,
      }),
    );
  });

  test('the OAuth button never appears in the initialize dialog', async () => {
    mockGetOAuthProviders.mockResolvedValue({ providers: ['github'] });
    renderSection();
    fireEvent.click(screen.getByRole('button', { name: /initialize & publish/i }));
    await act(async () => {
      jest.advanceTimersByTime(0);
    });
    expect(screen.queryByRole('button', { name: /connect with/i })).not.toBeInTheDocument();
  });
});

describe('RepositorySection — connected', () => {
  beforeEach(() => {
    gitStatus.connected = true;
    gitStatus.status = { branch: 'main', syncStatus: 'UP_TO_DATE', ahead: 0, behind: 0, lastSyncAt: null };
  });

  test('offers rotate and disconnect actions, but not connect/initialize', () => {
    renderSection();
    expect(screen.getByRole('button', { name: /rotate credential/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^disconnect$/i })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /connect to a remote/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /initialize & publish/i })).not.toBeInTheDocument();
  });

  test('shows how remote changes reach the project', async () => {
    renderSection();
    expect(await screen.findByText(/arrive instantly/i)).toBeInTheDocument();
    expect(mockGetGitLiveUpdates).toHaveBeenCalledWith(PROJECT_ID);
  });

  test('names the provider and the remote URL the project is connected to', () => {
    gitConnection.connection = {
      connected: true,
      provider: 'gitlab',
      remoteUrl: 'https://gitlab.internal/docs/handbook.git',
      currentBranch: 'main',
      defaultBranch: 'main',
      connectedAt: '2026-12-01T10:00:00.000Z',
    };
    renderSection();
    expect(screen.getByText('GitLab')).toBeInTheDocument();
    expect(screen.getByText('https://gitlab.internal/docs/handbook.git')).toBeInTheDocument();
  });

  test('shows the branch from the existing git status without fetching anything new', () => {
    renderSection();
    expect(screen.getByText('main')).toBeInTheDocument();
  });

  test.each([
    ['UP_TO_DATE', 'Up to date with the remote'],
    ['AHEAD', 'Has commits to push'],
    ['BEHIND', 'Has commits to pull'],
    ['DIVERGED', 'Diverged from the remote'],
    ['CONFLICTED', 'Has conflicts to resolve'],
    ['DISCONNECTED', 'Remote unreachable'],
    ['NEEDS_REAUTH', 'Reconnect needed — rotate the credential'],
  ])('describes the %s sync status in words, never as the raw value', (syncStatus, wording) => {
    gitStatus.status = { branch: 'main', syncStatus, ahead: 0, behind: 0, lastSyncAt: null };
    renderSection();
    expect(screen.getByText(wording)).toBeInTheDocument();
    expect(screen.queryByText(syncStatus)).not.toBeInTheDocument();
  });

  test('a verified rotation closes the dialog and confirms it without blocking, naming only the hint', async () => {
    renderSection();
    fireEvent.click(screen.getByRole('button', { name: /rotate credential/i }));
    fireEvent.change(screen.getByLabelText(/new access token/i), { target: { value: 'ghp_new_secret_value' } });
    fireEvent.click(screen.getByRole('button', { name: /^rotate credential$/i }));

    await waitFor(() => expect(mockRotateGitCredential).toHaveBeenCalledWith(PROJECT_ID, { token: 'ghp_new_secret_value' }));
    expect(await screen.findByRole('status')).toHaveTextContent('Credential updated — the new token ends in …a1b2.');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.queryByDisplayValue('ghp_new_secret_value')).not.toBeInTheDocument();
  });

  test('reads the live-update state again after a rotation, so a new token that may not manage webhooks says so at once', async () => {
    renderSection();
    await waitFor(() => expect(mockGetGitLiveUpdates).toHaveBeenCalledTimes(1));
    mockGetGitLiveUpdates.mockResolvedValue({
      mode: 'polling',
      reason: 'insufficient_permission',
      delivery: null,
      failureDetail: null,
      lastDeliveryAt: null,
      provider: 'github',
    });
    fireEvent.click(screen.getByRole('button', { name: /rotate credential/i }));
    fireEvent.change(screen.getByLabelText(/new access token/i), { target: { value: 'ghp_new_secret_value' } });
    fireEvent.click(screen.getByRole('button', { name: /^rotate credential$/i }));

    expect(await screen.findByText(/refused to register a webhook with this token/i)).toBeInTheDocument();
    expect(mockGetGitLiveUpdates).toHaveBeenCalledTimes(2);
  });

  test('says the hint is unknown when the server returned none', async () => {
    mockRotateGitCredential.mockResolvedValueOnce({ tokenHint: null });
    renderSection();
    fireEvent.click(screen.getByRole('button', { name: /rotate credential/i }));
    fireEvent.change(screen.getByLabelText(/new access token/i), { target: { value: 'ghp_new_secret_value' } });
    fireEvent.click(screen.getByRole('button', { name: /^rotate credential$/i }));

    expect(await screen.findByRole('status')).toHaveTextContent('ends in an unknown value');
  });

  test('drops the last confirmation when another rotation starts', async () => {
    renderSection();
    fireEvent.click(screen.getByRole('button', { name: /rotate credential/i }));
    fireEvent.change(screen.getByLabelText(/new access token/i), { target: { value: 'ghp_new_secret_value' } });
    fireEvent.click(screen.getByRole('button', { name: /^rotate credential$/i }));
    await screen.findByRole('status');

    fireEvent.click(screen.getByRole('button', { name: /rotate credential/i }));

    expect(screen.queryByText(/credential updated/i)).not.toBeInTheDocument();
  });

  test.each([
    ['github', false],
    ['gitlab', false],
    ['bitbucket', false],
    ['bitbucket-datacenter', true],
  ])('the rotate dialog for a %s connection asks which token it is: %s', (provider, offered) => {
    gitStatus.status = { branch: 'main', syncStatus: 'UP_TO_DATE', provider, ahead: 0, behind: 0, lastSyncAt: null };
    renderSection();
    fireEvent.click(screen.getByRole('button', { name: /rotate credential/i }));

    expect(screen.queryByRole('group', { name: 'Token type' }) !== null).toBe(offered);
  });

  test('shows the mapped error for a rejected rotation', async () => {
    mockRotateGitCredential.mockRejectedValueOnce(new ApiError(403, 'insufficient_role', 'nope'));
    renderSection();
    fireEvent.click(screen.getByRole('button', { name: /rotate credential/i }));
    fireEvent.change(screen.getByLabelText(/new access token/i), { target: { value: 'ghp_new_secret_value' } });
    fireEvent.click(screen.getByRole('button', { name: /^rotate credential$/i }));

    expect(await screen.findByRole('alert')).toHaveTextContent(/owner access to rotate/i);
  });

  test('the disconnect dialog names the consequence in its Dialog.Description', () => {
    renderSection();
    fireEvent.click(screen.getByRole('button', { name: /^disconnect$/i }));
    const dialog = screen.getByRole('dialog');
    const describedBy = dialog.getAttribute('aria-describedby');
    expect(describedBy).toBeTruthy();
    expect(document.querySelector(`[id="${describedBy}"]`)?.textContent).toMatch(/credential/i);
  });

  test('disconnecting only happens on the explicit confirm button', async () => {
    mockRefetchConnection.mockResolvedValue('not-connected');
    renderSection();
    fireEvent.click(screen.getByRole('button', { name: /^disconnect$/i }));
    expect(mockDisconnectRepository).not.toHaveBeenCalled();

    const dialog = screen.getByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: /^disconnect$/i }));

    await waitFor(() => expect(mockDisconnectRepository).toHaveBeenCalledWith(PROJECT_ID));
    await waitFor(() => expect(mockRefetchConnection).toHaveBeenCalled());
  });

  test('after a disconnect, reads the connection and not the status of a project that has no repository any more', async () => {
    let answerConnection: (state: string) => void = ignoreAnswer;
    mockRefetchConnection.mockReturnValue(
      new Promise<string>((resolve) => {
        answerConnection = resolve;
      }),
    );
    renderSection();
    fireEvent.click(screen.getByRole('button', { name: /^disconnect$/i }));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: /^disconnect$/i }));
    await waitFor(() => expect(mockRefetchConnection).toHaveBeenCalled());

    // The status is not read alongside the connection, while the old "connected" answer still stands.
    expect(mockRefetch).not.toHaveBeenCalled();
    await act(async () => {
      answerConnection('not-connected');
    });
    expect(mockRefetch).not.toHaveBeenCalled();
  });

  test.each([['connected'], ['failed']])('after a re-read that finds the project %s, reads its status too', async (state) => {
    mockRefetchConnection.mockResolvedValue(state);
    renderSection();
    fireEvent.click(screen.getByRole('button', { name: /^disconnect$/i }));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: /^disconnect$/i }));
    await waitFor(() => expect(mockRefetch).toHaveBeenCalled());
  });

  test('drops the last rotation confirmation once the repository is disconnected', async () => {
    mockRefetchConnection.mockResolvedValue('not-connected');
    const view = renderSection();
    fireEvent.click(screen.getByRole('button', { name: /rotate credential/i }));
    fireEvent.change(screen.getByLabelText(/new access token/i), { target: { value: 'ghp_new_secret_value' } });
    fireEvent.click(screen.getByRole('button', { name: /^rotate credential$/i }));
    expect(await screen.findByRole('status')).toHaveTextContent(/credential updated/i);

    fireEvent.click(screen.getByRole('button', { name: /^disconnect$/i }));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: /^disconnect$/i }));
    await waitFor(() => expect(mockRefetchConnection).toHaveBeenCalled());

    // Not connected, then connected again: the old token's hint must not come back.
    gitStatus.connected = false;
    view.rerender(<RepositorySection projectId={PROJECT_ID} />);
    gitStatus.connected = true;
    view.rerender(<RepositorySection projectId={PROJECT_ID} />);
    expect(screen.queryByText(/credential updated/i)).not.toBeInTheDocument();
  });

  test('the disconnect and rotate dialogs say what happens to a registered webhook', async () => {
    renderSection();
    expect(await screen.findByText(/arrive instantly/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /^disconnect$/i }));
    expect(screen.getByRole('dialog')).toHaveAccessibleDescription(expect.stringContaining(DISCONNECT_REMOVES_WEBHOOK));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: /cancel/i }));

    fireEvent.click(screen.getByRole('button', { name: /rotate credential/i }));
    expect(screen.getByRole('dialog')).toHaveAccessibleDescription(expect.stringContaining(ROTATE_KEEPS_WEBHOOK));
  });

  test('the disconnect and rotate dialogs say nothing of a webhook while the project polls', async () => {
    mockGetGitLiveUpdates.mockResolvedValue({
      mode: 'polling',
      reason: 'webhooks_disabled',
      delivery: null,
      failureDetail: null,
      lastDeliveryAt: null,
      provider: 'github',
    });
    renderSection();
    expect(await screen.findByText(/checked periodically/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /^disconnect$/i }));
    expect(screen.getByRole('dialog')).not.toHaveAccessibleDescription(expect.stringContaining('webhook'));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: /cancel/i }));

    fireEvent.click(screen.getByRole('button', { name: /rotate credential/i }));
    expect(screen.getByRole('dialog')).not.toHaveAccessibleDescription(expect.stringContaining('webhook'));
  });

  test('cancelling the disconnect dialog does not call disconnect', () => {
    renderSection();
    fireEvent.click(screen.getByRole('button', { name: /^disconnect$/i }));
    const dialog = screen.getByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: /cancel/i }));
    expect(mockDisconnectRepository).not.toHaveBeenCalled();
  });

  test('shows the mapped error for a rejected disconnect', async () => {
    mockDisconnectRepository.mockRejectedValueOnce(new ApiError(404, 'repository_not_connected', 'nope'));
    renderSection();
    fireEvent.click(screen.getByRole('button', { name: /^disconnect$/i }));
    const dialog = screen.getByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: /^disconnect$/i }));

    expect(await screen.findByRole('alert')).toHaveTextContent(/no connected repository/i);
    expect(mockRefetch).not.toHaveBeenCalled();
  });
});

/** Drives one hosted dialog's visibility seam and settles the resulting render. */
async function requestVisibility(key: string, open: boolean) {
  const seam = mockHostedDialogs.get(key);
  expect(seam).toBeDefined();
  await act(async () => {
    seam?.onOpenChange(open);
  });
}

/** Lets the newly opened dialog's own mount-time lookups settle before anything is asserted. */
async function settle() {
  await act(async () => {
    jest.advanceTimersByTime(0);
  });
}

describe('RepositorySection — hosted dialog visibility', () => {
  test('a request to reopen the connect dialog leaves it open', async () => {
    renderSection();
    fireEvent.click(screen.getByRole('button', { name: /connect to a remote/i }));
    await settle();
    await requestVisibility('connect', true);

    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(screen.getByLabelText(/remote url/i)).toBeInTheDocument();
  });

  test('a request to reopen the initialize dialog leaves it open', async () => {
    renderSection();
    fireEvent.click(screen.getByRole('button', { name: /initialize & publish/i }));
    await settle();
    await requestVisibility('initialize', true);

    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });

  test('closing the connect dialog through its own seam hides it', async () => {
    renderSection();
    fireEvent.click(screen.getByRole('button', { name: /connect to a remote/i }));
    await settle();
    await requestVisibility('connect', false);

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  test('closing the rotate dialog hides it, and a reopen request leaves it open', async () => {
    gitStatus.connected = true;
    renderSection();
    fireEvent.click(screen.getByRole('button', { name: /rotate credential/i }));
    expect(screen.getByLabelText(/new access token/i)).toBeInTheDocument();

    await requestVisibility('rotate', true);
    expect(screen.getByLabelText(/new access token/i)).toBeInTheDocument();

    await requestVisibility('rotate', false);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  test('a request to reopen the disconnect dialog leaves it open', async () => {
    gitStatus.connected = true;
    renderSection();
    fireEvent.click(screen.getByRole('button', { name: /^disconnect$/i }));
    await requestVisibility('disconnect', true);

    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });
});

describe('RepositorySection — no hardcoded colors', () => {
  test('every rendered className carries only design tokens, disconnected view', () => {
    renderSection();
    fireEvent.click(screen.getByRole('button', { name: /connect to a remote/i }));
    for (const element of document.querySelectorAll('[class]')) {
      const className = element.getAttribute('class') ?? '';
      expect(className).not.toMatch(/#[0-9a-fA-F]{3,8}/);
      expect(className).not.toMatch(/rgb\(/);
    }
  });

  test('every rendered className carries only design tokens, connected view', () => {
    gitStatus.connected = true;
    gitStatus.status = { branch: 'main', syncStatus: 'UP_TO_DATE', ahead: 0, behind: 0, lastSyncAt: null };
    renderSection();
    fireEvent.click(screen.getByRole('button', { name: /^disconnect$/i }));
    for (const element of document.querySelectorAll('[class]')) {
      const className = element.getAttribute('class') ?? '';
      expect(className).not.toMatch(/#[0-9a-fA-F]{3,8}/);
      expect(className).not.toMatch(/rgb\(/);
    }
  });
});

describe('RepositorySection — token secrecy', () => {
  test('never logs a submitted token to the console', async () => {
    const logSpy = jest.spyOn(console, 'log').mockImplementation(() => undefined);
    const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => undefined);

    renderSection();
    fireEvent.click(screen.getByRole('button', { name: /connect to a remote/i }));
    fillValidForm();
    fireEvent.click(screen.getByRole('button', { name: /^connect$/i }));
    await waitFor(() => expect(mockConnectRepository).toHaveBeenCalled());

    const secret = 'ghp_super_secret_token';
    for (const spy of [logSpy, warnSpy, errorSpy]) {
      for (const call of spy.mock.calls) {
        expect(call.join(' ')).not.toContain(secret);
      }
    }
    logSpy.mockRestore();
    warnSpy.mockRestore();
    errorSpy.mockRestore();
  });
});

describe('RepositorySection — a connection whose working tree is missing', () => {
  it('offers re-attaching instead of connecting again, and re-reads the status once it is done', async () => {
    gitStatus.needsReattach = true;
    mockReattachRepository.mockResolvedValue({ reattached: true, branch: 'main' });
    renderSection();

    expect(screen.getByText('Repository needs to be re-attached')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /connect to a remote/i })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Re-attach' }));

    await waitFor(() => expect(mockRefetch).toHaveBeenCalled());
    expect(mockReattachRepository).toHaveBeenCalledWith(PROJECT_ID);
  });
});
