import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ConnectOrInitializeDialog } from '@/components/git/repository-connect-dialog';
import { ApiError } from '@/lib/api/transport';
import { CHOOSE_PROVIDER_MESSAGE, describeRemoteLookupFailure } from '@/components/git/repository-error-messages';
import { WEBHOOK_NOTICE } from '@/components/git/provider-picker';
import { tooltipOf } from '../../helpers/tooltip';
import type { GitProvider } from '@asciidocollab/shared';
import { openOptions, pickOption } from '../../helpers/select';
import { GIT_PROVIDER_DESCRIPTORS } from '@/lib/git/git-provider-descriptors';

/** Placeholder for a deferred handle before its promise executor assigns the real one. */
const noop = () => undefined;

const mockConnectRepository = jest.fn();
const mockInitializeRepository = jest.fn();
const mockGetGitOperation = jest.fn();
const mockGetOAuthProviders = jest.fn();
const mockStartGitOAuth = jest.fn();
const mockNavigateTo = jest.fn();
const mockListRemoteBranches = jest.fn();
const mockGetGitProviders = jest.fn();

jest.mock('@/lib/navigate', () => ({
  navigateTo: (...parameters: unknown[]) => mockNavigateTo(...parameters),
}));

jest.mock('@/lib/api/git', () => ({
  ...jest.requireActual('@/lib/api/git'),
  connectRepository: (...parameters: unknown[]) => mockConnectRepository(...parameters),
  initializeRepository: (...parameters: unknown[]) => mockInitializeRepository(...parameters),
  getGitOperation: (...parameters: unknown[]) => mockGetGitOperation(...parameters),
  getOAuthProviders: (...parameters: unknown[]) => mockGetOAuthProviders(...parameters),
  startGitOAuth: (...parameters: unknown[]) => mockStartGitOAuth(...parameters),
  listRemoteBranches: (...parameters: unknown[]) => mockListRemoteBranches(...parameters),
  getGitProviders: (...parameters: unknown[]) => mockGetGitProviders(...parameters),
}));

jest.useFakeTimers();

const PROJECT_ID = 'proj-1';
const REMOTE_URL = 'https://github.com/acme/handbook.git';

/** A never-settling promise plus the handles that settle it, for driving in-flight request states. */
function deferred(): { promise: Promise<unknown>; resolve: (value: unknown) => void; reject: (reason: unknown) => void } {
  let resolve: (value: unknown) => void = noop;
  let reject: (reason: unknown) => void = noop;
  const promise = new Promise<unknown>((resolveIt, rejectIt) => {
    resolve = resolveIt;
    reject = rejectIt;
  });
  // A rejection settled after unmount is handled by the component's own catch; this keeps Node from
  // reporting the not-yet-attached rejection in the window before that.
  promise.catch(() => undefined);
  return { promise, resolve, reject };
}

function renderDialog(mode: 'connect' | 'initialize' = 'connect') {
  const onOpenChange = jest.fn();
  const onSucceeded = jest.fn();
  const view = render(
    <ConnectOrInitializeDialog
      projectId={PROJECT_ID}
      mode={mode}
      open
      onOpenChange={onOpenChange}
      onSucceeded={onSucceeded}
    />,
  );
  return { onOpenChange, onSucceeded, unmount: view.unmount };
}

/** Fills the shared form with a valid remote URL and token, and optionally a branch. */
function fillForm(options: { branch?: string } = {}) {
  fireEvent.change(screen.getByLabelText(/remote url/i), { target: { value: REMOTE_URL } });
  fireEvent.change(screen.getByLabelText(/^access token$/i), { target: { value: 'ghp_secret' } });
  if (options.branch !== undefined) {
    fireEvent.change(screen.getByLabelText(/branch/i), { target: { value: options.branch } });
  }
}

beforeEach(() => {
  jest.clearAllMocks();
  mockConnectRepository.mockResolvedValue({ repository: {} });
  mockInitializeRepository.mockResolvedValue({ operationId: 'op1', projectId: PROJECT_ID });
  mockGetGitOperation.mockResolvedValue({
    id: 'op1',
    kind: 'INITIALIZE',
    state: 'QUEUED',
    progress: 0,
    errorCode: null,
    driftSummary: null,
  });
  mockGetOAuthProviders.mockResolvedValue({ providers: [] });
  mockStartGitOAuth.mockResolvedValue({ authorizeUrl: 'https://github.com/login/oauth/authorize?mock=1' });
  // An empty remote by default, so the branch field stays free text unless a test lists branches.
  mockListRemoteBranches.mockResolvedValue({ defaultBranch: null, branches: [] });
  mockGetGitProviders.mockResolvedValue({ providers: [] });
});

/** The provider select. */
function providerSelect() {
  return screen.getByRole('combobox', { name: 'Provider' });
}

/**
 * Waits until the read of which providers this server offers has settled and been rendered. The
 * answer is awaited inside `act`, so the state it sets renders before this returns: settled outside
 * `act` (say, during a `waitFor`), React would queue that render on the scheduler's real `setTimeout`,
 * captured before fake timers were installed, so whether it had rendered by the next step would
 * depend on wall-clock time.
 */
async function settleProviders() {
  expect(mockGetGitProviders).toHaveBeenCalledTimes(1);
  await act(async () => {
    await Promise.allSettled(mockGetGitProviders.mock.results.map((result) => result.value));
  });
}

/** Picks a provider in the select, as the user would. */
function chooseProvider(provider: GitProvider) {
  pickOption(providerSelect(), GIT_PROVIDER_DESCRIPTORS[provider].label);
}

afterEach(() => {
  jest.clearAllTimers();
});

describe('ConnectOrInitializeDialog token guide', () => {
  test.each(['connect', 'initialize'] as const)(
    'the %s dialog names no provider guide until a provider is chosen, then names that one',
    (mode) => {
      renderDialog(mode);
      expect(screen.getByText(/choose a provider first/i)).toBeInTheDocument();
      expect(screen.queryByRole('link', { name: /guide/i })).not.toBeInTheDocument();

      pickOption(screen.getByRole('combobox', { name: 'Provider' }), 'GitLab');
      expect(screen.getByRole('link', { name: /guide/i })).toHaveTextContent("Read GitLab's guide");
      expect(screen.queryByText(/choose a provider first/i)).not.toBeInTheDocument();
    },
  );
});

describe('ConnectOrInitializeDialog submission guards', () => {
  test('submitting an empty form sends no request', async () => {
    renderDialog();
    await act(async () => {
      jest.advanceTimersByTime(0);
    });

    fireEvent.submit(screen.getByLabelText(/remote url/i).closest('form') ?? document.createElement('form'));

    expect(mockConnectRepository).not.toHaveBeenCalled();
  });

  test('sends the trimmed branch when one is entered', async () => {
    renderDialog();
    fillForm({ branch: '  develop  ' });
    fireEvent.click(screen.getByRole('button', { name: /^connect$/i }));

    await waitFor(() =>
      expect(mockConnectRepository).toHaveBeenCalledWith(PROJECT_ID, {
        provider: 'github',
        remoteUrl: REMOTE_URL,
        token: 'ghp_secret',
        branch: 'develop',
      }),
    );
  });

  test('cancelling asks to close without sending anything', async () => {
    const { onOpenChange } = renderDialog();
    await act(async () => {
      jest.advanceTimersByTime(0);
    });

    fireEvent.click(screen.getByRole('button', { name: /^cancel$/i }));

    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(mockConnectRepository).not.toHaveBeenCalled();
  });

  test('stays open when Escape is pressed or a pointer goes down outside it', async () => {
    const { onOpenChange } = renderDialog();
    await act(async () => {
      jest.advanceTimersByTime(0);
    });

    fireEvent.keyDown(document.body, { key: 'Escape' });
    fireEvent.pointerDown(document.body, { button: 0, ctrlKey: false });

    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(onOpenChange).not.toHaveBeenCalled();
  });
});

describe('ConnectOrInitializeDialog guided-connect availability lookup', () => {
  test('hides the guided button when the availability lookup is refused', async () => {
    mockGetOAuthProviders.mockRejectedValue(new ApiError(500, 'internal_error', 'boom'));
    renderDialog();

    await waitFor(() => expect(mockGetOAuthProviders).toHaveBeenCalled());
    await act(async () => {
      jest.advanceTimersByTime(0);
    });

    expect(screen.queryByRole('button', { name: /connect with/i })).not.toBeInTheDocument();
    expect(screen.getByLabelText(/remote url/i)).toBeInTheDocument();
  });

  test('hides the guided button when the availability lookup never reaches the server', async () => {
    mockGetOAuthProviders.mockRejectedValue(new TypeError('Failed to fetch'));
    renderDialog();

    await waitFor(() => expect(mockGetOAuthProviders).toHaveBeenCalled());
    await act(async () => {
      jest.advanceTimersByTime(0);
    });

    expect(screen.queryByRole('button', { name: /connect with/i })).not.toBeInTheDocument();
  });

  test('drops an availability result that resolves after the dialog is gone', async () => {
    const pending = deferred();
    mockGetOAuthProviders.mockReturnValue(pending.promise);
    const { unmount } = renderDialog();

    unmount();
    await act(async () => {
      pending.resolve({ providers: ['github'] });
    });

    expect(screen.queryByRole('button', { name: /connect with/i })).not.toBeInTheDocument();
  });

  test('drops an availability failure that settles after the dialog is gone', async () => {
    const pending = deferred();
    mockGetOAuthProviders.mockReturnValue(pending.promise);
    const { unmount } = renderDialog();

    unmount();
    await act(async () => {
      pending.reject(new Error('network down'));
    });

    expect(screen.queryByRole('button', { name: /connect with/i })).not.toBeInTheDocument();
  });
});

describe('ConnectOrInitializeDialog requests that settle after dismissal', () => {
  test('a connect that resolves after dismissal reports no success', async () => {
    const pending = deferred();
    mockConnectRepository.mockReturnValue(pending.promise);
    const { onSucceeded, unmount } = renderDialog();
    fillForm();
    fireEvent.click(screen.getByRole('button', { name: /^connect$/i }));
    await waitFor(() => expect(mockConnectRepository).toHaveBeenCalled());

    unmount();
    await act(async () => {
      pending.resolve({ repository: {} });
    });

    expect(onSucceeded).not.toHaveBeenCalled();
  });

  test('a connect that is refused after dismissal shows no error', async () => {
    const pending = deferred();
    mockConnectRepository.mockReturnValue(pending.promise);
    const { unmount } = renderDialog();
    fillForm();
    fireEvent.click(screen.getByRole('button', { name: /^connect$/i }));
    await waitFor(() => expect(mockConnectRepository).toHaveBeenCalled());

    unmount();
    await act(async () => {
      pending.reject(new ApiError(403, 'insufficient_role', 'nope'));
    });

    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  test('an initialize that resolves after dismissal starts no polling', async () => {
    const pending = deferred();
    mockInitializeRepository.mockReturnValue(pending.promise);
    const { unmount } = renderDialog('initialize');
    fillForm();
    fireEvent.click(screen.getByRole('button', { name: /^initialize & publish$/i }));
    await waitFor(() => expect(mockInitializeRepository).toHaveBeenCalled());

    unmount();
    await act(async () => {
      pending.resolve({ operationId: 'op1', projectId: PROJECT_ID });
    });

    expect(mockGetGitOperation).not.toHaveBeenCalled();
  });

  test('a guided-connect start that resolves after dismissal never redirects', async () => {
    mockGetOAuthProviders.mockResolvedValue({ providers: ['github'] });
    const pending = deferred();
    mockStartGitOAuth.mockReturnValue(pending.promise);
    const { unmount } = renderDialog();
    fireEvent.change(screen.getByLabelText(/remote url/i), { target: { value: REMOTE_URL } });
    const guided = await screen.findByRole('button', { name: /connect with github/i });
    fireEvent.click(guided);
    await waitFor(() => expect(mockStartGitOAuth).toHaveBeenCalled());

    unmount();
    await act(async () => {
      pending.resolve({ authorizeUrl: 'https://github.com/login/oauth/authorize?mock=1' });
    });

    expect(mockNavigateTo).not.toHaveBeenCalled();
  });

  test('a guided-connect start refused after dismissal shows no error', async () => {
    mockGetOAuthProviders.mockResolvedValue({ providers: ['github'] });
    const pending = deferred();
    mockStartGitOAuth.mockReturnValue(pending.promise);
    const { unmount } = renderDialog();
    fireEvent.change(screen.getByLabelText(/remote url/i), { target: { value: REMOTE_URL } });
    const guided = await screen.findByRole('button', { name: /connect with github/i });
    fireEvent.click(guided);
    await waitFor(() => expect(mockStartGitOAuth).toHaveBeenCalled());

    unmount();
    await act(async () => {
      pending.reject(new ApiError(403, 'insufficient_role', 'nope'));
    });

    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });
});

describe('ConnectOrInitializeDialog initialize outcomes', () => {
  test('shows the mapped message when the queue request itself is refused', async () => {
    mockInitializeRepository.mockRejectedValue(new ApiError(409, 'already_connected', 'nope'));
    renderDialog('initialize');
    fillForm();
    fireEvent.click(screen.getByRole('button', { name: /^initialize & publish$/i }));

    expect(await screen.findByRole('alert')).toHaveTextContent(/already has a connected repository/i);
  });

  test('shows a neutral working label for a progress state it has no wording for', async () => {
    mockGetGitOperation.mockResolvedValue({
      id: 'op1',
      kind: 'INITIALIZE',
      state: 'PREPARING',
      progress: 12,
      errorCode: null,
      driftSummary: null,
    });
    renderDialog('initialize');
    fillForm();
    fireEvent.click(screen.getByRole('button', { name: /^initialize & publish$/i }));

    expect(await screen.findByText(/working…\s*12%/i)).toBeInTheDocument();
  });

  test('closing during the poll asks to close and leaves the operation running', async () => {
    const { onOpenChange } = renderDialog('initialize');
    fillForm();
    fireEvent.click(screen.getByRole('button', { name: /^initialize & publish$/i }));
    await screen.findByRole('status');

    fireEvent.click(screen.getByRole('button', { name: /^close$/i }));

    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  test('reports an aborted initialize above the form and lets the author cancel', async () => {
    const { onOpenChange } = renderDialog('initialize');
    fillForm();
    fireEvent.click(screen.getByRole('button', { name: /^initialize & publish$/i }));
    await waitFor(() => expect(mockGetGitOperation).toHaveBeenCalledTimes(1));

    mockGetGitOperation.mockResolvedValue({
      id: 'op1',
      kind: 'INITIALIZE',
      state: 'ABORTED',
      progress: 55,
      errorCode: null,
      driftSummary: null,
    });
    await act(async () => {
      jest.advanceTimersByTime(1500);
    });

    expect(await screen.findByRole('alert')).toHaveTextContent(/was aborted/i);
    expect(screen.getByLabelText(/remote url/i)).toHaveValue(REMOTE_URL);
    fireEvent.click(screen.getByRole('button', { name: /^cancel$/i }));
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  test('cancelling after a failed initialize asks to close', async () => {
    const { onOpenChange } = renderDialog('initialize');
    fillForm();
    fireEvent.click(screen.getByRole('button', { name: /^initialize & publish$/i }));
    await waitFor(() => expect(mockGetGitOperation).toHaveBeenCalledTimes(1));

    mockGetGitOperation.mockResolvedValue({
      id: 'op1',
      kind: 'INITIALIZE',
      state: 'FAILED',
      progress: 40,
      errorCode: 'repository_unreachable',
      driftSummary: null,
    });
    await act(async () => {
      jest.advanceTimersByTime(1500);
    });

    expect(await screen.findByRole('alert')).toHaveTextContent(/could not be reached/i);
    fireEvent.click(screen.getByRole('button', { name: /^cancel$/i }));
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  test('a poll that answers after dismissal changes nothing', async () => {
    const pending = deferred();
    mockGetGitOperation.mockReturnValue(pending.promise);
    const { onSucceeded, unmount } = renderDialog('initialize');
    fillForm();
    fireEvent.click(screen.getByRole('button', { name: /^initialize & publish$/i }));
    await waitFor(() => expect(mockGetGitOperation).toHaveBeenCalled());

    unmount();
    await act(async () => {
      pending.resolve({
        id: 'op1',
        kind: 'INITIALIZE',
        state: 'SUCCEEDED',
        progress: 100,
        errorCode: null,
        driftSummary: null,
      });
    });

    expect(onSucceeded).not.toHaveBeenCalled();
  });
});

/** Ends the polled initialize with `errorCode` on the next poll tick. */
async function failPolledInitialize(errorCode: string) {
  await waitFor(() => expect(mockGetGitOperation).toHaveBeenCalledTimes(1));
  mockGetGitOperation.mockResolvedValue({
    id: 'op1',
    kind: 'INITIALIZE',
    state: 'FAILED',
    progress: 40,
    errorCode,
    driftSummary: null,
  });
  await act(async () => {
    jest.advanceTimersByTime(1500);
  });
}

const HOST_NOT_ALLOWED_MESSAGE =
  'This server is not allowed to reach git.internal.example. Ask an administrator to add the host to the git egress allowlist.';

describe('ConnectOrInitializeDialog retry after a failed initialize', () => {
  test('returns to the form with the failure in its error region, keeping what was submitted', async () => {
    renderDialog('initialize');
    chooseProvider('gitlab');
    fillForm({ branch: 'trunk' });
    fireEvent.click(screen.getByRole('button', { name: /^initialize & publish$/i }));
    await failPolledInitialize('authentication_failed');

    expect(await screen.findByRole('alert')).toHaveTextContent('The token was rejected. Check it and try again.');
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    expect(providerSelect()).toHaveTextContent(/^GitLab$/);
    expect(screen.getByLabelText(/remote url/i)).toHaveValue(REMOTE_URL);
    expect(screen.getByLabelText(/branch/i)).toHaveValue('trunk');
  });

  test('keeps the token too, so the initialize can be resubmitted without retyping anything', async () => {
    renderDialog('initialize');
    fillForm();
    fireEvent.click(screen.getByRole('button', { name: /^initialize & publish$/i }));
    await failPolledInitialize('authentication_failed');

    await screen.findByRole('alert');
    expect(screen.getByLabelText(/^access token$/i)).toHaveValue('ghp_secret');
    expect(screen.queryByText(/enter the access token again/i)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^initialize & publish$/i })).toBeEnabled();
  });

  test('keeps everything typed when the initialize is aborted', async () => {
    renderDialog('initialize');
    fillForm({ branch: 'trunk' });
    fireEvent.click(screen.getByRole('button', { name: /^initialize & publish$/i }));
    await waitFor(() => expect(mockGetGitOperation).toHaveBeenCalledTimes(1));
    mockGetGitOperation.mockResolvedValue({
      id: 'op1',
      kind: 'INITIALIZE',
      state: 'ABORTED',
      progress: 10,
      errorCode: null,
      driftSummary: null,
    });
    await act(async () => {
      jest.advanceTimersByTime(1500);
    });

    expect(await screen.findByRole('alert')).toHaveTextContent('The initialize was aborted.');
    expect(screen.getByLabelText(/remote url/i)).toHaveValue(REMOTE_URL);
    expect(screen.getByLabelText(/^access token$/i)).toHaveValue('ghp_secret');
    expect(screen.getByLabelText(/branch/i)).toHaveValue('trunk');
  });

  test('lets the author re-enter the token and resubmit', async () => {
    renderDialog('initialize');
    fillForm();
    fireEvent.click(screen.getByRole('button', { name: /^initialize & publish$/i }));
    await failPolledInitialize('authentication_failed');
    await screen.findByRole('alert');

    mockInitializeRepository.mockResolvedValueOnce({ operationId: 'op2', projectId: PROJECT_ID });
    mockGetGitOperation.mockResolvedValue({
      id: 'op2',
      kind: 'INITIALIZE',
      state: 'QUEUED',
      progress: 0,
      errorCode: null,
      driftSummary: null,
    });
    fireEvent.change(screen.getByLabelText(/^access token$/i), { target: { value: 'ghp_corrected' } });
    fireEvent.click(screen.getByRole('button', { name: /^initialize & publish$/i }));

    await waitFor(() =>
      expect(mockInitializeRepository).toHaveBeenLastCalledWith(PROJECT_ID, {
        provider: 'github',
        remoteUrl: REMOTE_URL,
        token: 'ghp_corrected',
        branch: undefined,
      }),
    );
    await waitFor(() => expect(mockGetGitOperation).toHaveBeenCalledWith(PROJECT_ID, 'op2'));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  test('names the refused host when the server is not allowed to reach it', async () => {
    renderDialog('initialize');
    fireEvent.change(screen.getByLabelText(/remote url/i), {
      target: { value: 'https://git.internal.example/team/notes.git' },
    });
    chooseProvider('gitlab');
    fireEvent.change(screen.getByLabelText(/^access token$/i), { target: { value: 'ghp_secret' } });
    fireEvent.click(screen.getByRole('button', { name: /^initialize & publish$/i }));
    await failPolledInitialize('remote_host_not_allowed');

    expect(await screen.findByRole('alert')).toHaveTextContent(HOST_NOT_ALLOWED_MESSAGE);
  });
});

describe('ConnectOrInitializeDialog on a self-hosted server', () => {
  const SELF_HOSTED_URL = 'https://gitlab.internal/docs/handbook.git';

  test.each(['connect', 'initialize'] as const)(
    'the %s form names no provider for an unrecognized server, and waits for the user to choose one',
    async (mode) => {
      renderDialog(mode);
      fireEvent.change(screen.getByLabelText(/remote url/i), { target: { value: SELF_HOSTED_URL } });
      fireEvent.change(screen.getByLabelText(/^access token$/i), { target: { value: 'glpat_secret' } });

      expect(providerSelect()).toHaveTextContent(/^Choose the provider$/);
      expect(screen.getByText(/self-hosted server is not recognized from its URL/i)).toBeInTheDocument();
      const submit = screen.getByRole('button', { name: mode === 'connect' ? /^connect$/i : /^initialize & publish$/i });
      expect(submit).toHaveAttribute('aria-disabled', 'true');
      await act(async () => {
        jest.advanceTimersByTime(600);
      });
      // Nothing is sent as if to a provider nobody chose.
      expect(mockListRemoteBranches).not.toHaveBeenCalled();

      chooseProvider('gitlab');
      expect(providerSelect()).toHaveTextContent(/^GitLab$/);
      expect(submit).not.toHaveAttribute('aria-disabled', 'true');
    },
  );

  test('says why the submit waits, in its tooltip', async () => {
    renderDialog('connect');
    fireEvent.change(screen.getByLabelText(/remote url/i), { target: { value: SELF_HOSTED_URL } });
    fireEvent.change(screen.getByLabelText(/^access token$/i), { target: { value: 'glpat_secret' } });

    expect(await reasonOf(screen.getByRole('button', { name: /^connect$/i }))).toBe(CHOOSE_PROVIDER_MESSAGE);
  });

  test('keeps following a public provider URL without asking', () => {
    renderDialog('connect');
    fireEvent.change(screen.getByLabelText(/remote url/i), { target: { value: 'https://gitlab.com/docs/handbook.git' } });

    expect(providerSelect()).toHaveTextContent(/^GitLab$/);
  });

  test('says a webhook is registered on the repository and removed on disconnect', () => {
    renderDialog('connect');
    expect(screen.getByText(WEBHOOK_NOTICE)).toBeInTheDocument();
  });
});

describe('ConnectOrInitializeDialog connect refusals', () => {
  test('keeps the form filled in when the server refuses, so the author can correct and resubmit', async () => {
    mockConnectRepository.mockRejectedValueOnce(new ApiError(401, 'authentication_failed', 'nope'));
    const { onSucceeded } = renderDialog('connect');
    fillForm({ branch: 'trunk' });
    fireEvent.click(screen.getByRole('button', { name: /^connect$/i }));

    expect(await screen.findByRole('alert')).toHaveTextContent('The token was rejected. Check it and try again.');
    expect(screen.getByLabelText(/remote url/i)).toHaveValue(REMOTE_URL);
    expect(screen.getByLabelText(/^access token$/i)).toHaveValue('ghp_secret');
    expect(screen.getByLabelText(/branch/i)).toHaveValue('trunk');

    fireEvent.change(screen.getByLabelText(/^access token$/i), { target: { value: 'ghp_corrected' } });
    fireEvent.click(screen.getByRole('button', { name: /^connect$/i }));

    await waitFor(() =>
      expect(mockConnectRepository).toHaveBeenLastCalledWith(PROJECT_ID, {
        provider: 'github',
        remoteUrl: REMOTE_URL,
        token: 'ghp_corrected',
        branch: 'trunk',
      }),
    );
    await waitFor(() => expect(onSucceeded).toHaveBeenCalled());
  });

  test('keeps the form filled in when the request never reaches the server', async () => {
    mockConnectRepository.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    renderDialog('connect');
    fillForm();
    fireEvent.click(screen.getByRole('button', { name: /^connect$/i }));

    expect(await screen.findByRole('alert')).toHaveTextContent("Couldn't connect the repository.");
    expect(screen.getByLabelText(/remote url/i)).toHaveValue(REMOTE_URL);
    expect(screen.getByLabelText(/^access token$/i)).toHaveValue('ghp_secret');
    expect(screen.getByRole('button', { name: /^connect$/i })).toBeEnabled();
  });

  test('names the refused host when the server is not allowed to reach it', async () => {
    mockConnectRepository.mockRejectedValueOnce(new ApiError(422, 'remote_host_not_allowed', 'not allowed'));
    renderDialog('connect');
    fireEvent.change(screen.getByLabelText(/remote url/i), {
      target: { value: 'https://git.internal.example/team/notes.git' },
    });
    chooseProvider('gitlab');
    fireEvent.change(screen.getByLabelText(/^access token$/i), { target: { value: 'ghp_secret' } });
    fireEvent.click(screen.getByRole('button', { name: /^connect$/i }));

    expect(await screen.findByRole('alert')).toHaveTextContent(HOST_NOT_ALLOWED_MESSAGE);
    expect(screen.queryByText(/could not be reached/i)).not.toBeInTheDocument();
  });
});

/** Lets the branch lookup's typing pause elapse and its answer land. */
async function settleLookup() {
  await act(async () => {
    jest.advanceTimersByTime(600);
  });
}

describe('ConnectOrInitializeDialog branch lookup', () => {
  test("lists the remote's branches once the URL and token are in, pre-selecting the default", async () => {
    mockListRemoteBranches.mockResolvedValue({ defaultBranch: 'main', branches: ['develop', 'main'] });
    renderDialog('connect');
    fillForm();
    await settleLookup();

    expect(mockListRemoteBranches).toHaveBeenCalledWith(
      { provider: 'github', remoteUrl: REMOTE_URL, token: 'ghp_secret' },
      expect.any(AbortSignal),
    );
    const branch = screen.getByRole('combobox', { name: /branch/i });
    expect(branch).toHaveValue('main');
    expect(screen.getByText(/token accepted\. 2 branches found/i)).toBeInTheDocument();

    fireEvent.focus(branch);
    fireEvent.click(screen.getByRole('option', { name: 'develop' }));
    fireEvent.click(screen.getByRole('button', { name: /^connect$/i }));

    await waitFor(() =>
      expect(mockConnectRepository).toHaveBeenCalledWith(PROJECT_ID, {
        provider: 'github',
        remoteUrl: REMOTE_URL,
        token: 'ghp_secret',
        branch: 'develop',
      }),
    );
  });

  test('looks up immediately when the token field loses focus', async () => {
    renderDialog('connect');
    fillForm();
    fireEvent.blur(screen.getByLabelText(/^access token$/i));

    await waitFor(() => expect(mockListRemoteBranches).toHaveBeenCalledTimes(1));
  });

  test("reports a rejected token in the dialog's error region before anything is submitted", async () => {
    mockListRemoteBranches.mockRejectedValue(new ApiError(401, 'authentication_failed', 'nope'));
    renderDialog('connect');
    fillForm();
    await settleLookup();

    expect(await screen.findByRole('alert')).toHaveTextContent('The token was rejected — check that it is correct and has not expired.');
    expect(mockConnectRepository).not.toHaveBeenCalled();
    expect(screen.getByLabelText(/branch/i)).not.toHaveAttribute('role', 'combobox');
    // The same token would be refused again on submit, so the button waits for a corrected one.
    expect(screen.getByRole('button', { name: /^connect$/i })).toBeDisabled();
  });

  test('says the lookup failed without getting stuck loading when the request never reaches the server', async () => {
    mockListRemoteBranches.mockRejectedValue(new TypeError('Failed to fetch'));
    renderDialog('connect');
    fillForm();
    await settleLookup();

    expect(await screen.findByRole('alert')).toHaveTextContent("Couldn't load the repository's branches.");
    expect(screen.queryByText(/loading branches/i)).not.toBeInTheDocument();
  });

  test('confirms an empty remote is ready to initialize, leaving the branch free to name', async () => {
    renderDialog('initialize');
    fillForm();
    await settleLookup();

    expect(await screen.findByText(/the repository is empty, ready to initialize/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/branch/i)).toHaveValue('');
  });

  test('warns that initialize needs an empty remote, while still suggesting its branches as free text', async () => {
    mockListRemoteBranches.mockResolvedValue({ defaultBranch: 'main', branches: ['main'] });
    renderDialog('initialize');
    fillForm();
    await settleLookup();

    expect(await screen.findByText(/initialize needs an empty repository/i)).toBeInTheDocument();
    const branch = screen.getByRole('combobox', { name: /branch/i });
    expect(branch).toHaveValue('');
    fireEvent.change(branch, { target: { value: 'brand-new' } });
    expect(branch).toHaveValue('brand-new');
  });

  test('drops a stale lookup when the URL changes before it answers', async () => {
    let answerFirst: (value: unknown) => void = noop;
    mockListRemoteBranches.mockReturnValueOnce(
      new Promise((resolve) => {
        answerFirst = resolve;
      }),
    );
    renderDialog('connect');
    fillForm();
    await settleLookup();
    fireEvent.change(screen.getByLabelText(/remote url/i), { target: { value: 'https://github.com/acme/other.git' } });
    await act(async () => {
      answerFirst({ defaultBranch: 'main', branches: ['main', 'stale'] });
    });

    expect(screen.queryByRole('combobox', { name: /branch/i })).not.toBeInTheDocument();
    expect(screen.getByLabelText(/branch/i)).toHaveValue('');
  });
});

describe('ConnectOrInitializeDialog Bitbucket Cloud and Data Center', () => {
  const DATA_CENTER_URL = 'https://bitbucket.example.com/scm/docs/handbook.git';

  test('offers Bitbucket Cloud and Bitbucket Data Center as separate providers', async () => {
    renderDialog('connect');
    await act(async () => {
      jest.advanceTimersByTime(0);
    });

    openOptions(providerSelect());
    expect(screen.getByRole('option', { name: 'Bitbucket Cloud' })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'Bitbucket Data Center' })).toBeInTheDocument();
  });

  test('asks which token a Data Center user holds, and the username only for a personal one', async () => {
    renderDialog('connect');
    await act(async () => {
      jest.advanceTimersByTime(0);
    });
    expect(screen.queryByRole('group', { name: 'Token type' })).not.toBeInTheDocument();
    expect(screen.queryByLabelText(/username/i)).not.toBeInTheDocument();

    chooseProvider('bitbucket');
    expect(screen.queryByRole('group', { name: 'Token type' })).not.toBeInTheDocument();

    chooseProvider('bitbucket-datacenter');
    expect(screen.getByRole('radio', { name: 'Personal token (mine)' })).toBeChecked();
    expect(screen.getByLabelText('Your Bitbucket username')).toBeRequired();

    fireEvent.click(screen.getByRole('radio', { name: 'Project or repository token' }));
    expect(screen.queryByLabelText(/username/i)).not.toBeInTheDocument();
  });

  test('asks for no server URL: the server is read from the clone URL', async () => {
    renderDialog('connect');
    chooseProvider('bitbucket-datacenter');
    expect(screen.queryByLabelText(/server url/i)).not.toBeInTheDocument();
  });

  test('shows each provider its own URL and token placeholders and token guide', async () => {
    renderDialog('connect');
    await act(async () => {
      jest.advanceTimersByTime(0);
    });

    chooseProvider('bitbucket');
    expect(screen.getByLabelText(/remote url/i)).toHaveAttribute('placeholder', 'https://bitbucket.org/workspace/repo.git');
    expect(screen.getByRole('link', { name: /bitbucket cloud/i })).toHaveAttribute(
      'href',
      'https://support.atlassian.com/bitbucket-cloud/docs/create-an-api-token/',
    );

    chooseProvider('bitbucket-datacenter');
    expect(screen.getByLabelText(/remote url/i)).toHaveAttribute('placeholder', expect.stringContaining('/scm/'));
    expect(screen.getByLabelText(/^access token$/i)).toHaveAttribute('placeholder', 'HTTP access token');
    expect(screen.getByRole('link', { name: /bitbucket data center/i })).toHaveAttribute(
      'href',
      'https://confluence.atlassian.com/bitbucketserver/http-access-tokens-939515499.html',
    );
  });

  test('selects Data Center from a pasted /scm/ URL and connects with the username given', async () => {
    renderDialog('connect');
    fireEvent.change(screen.getByLabelText(/remote url/i), { target: { value: DATA_CENTER_URL } });
    expect(providerSelect()).toHaveTextContent(/^Bitbucket Data Center$/);

    fireEvent.change(screen.getByLabelText(/^access token$/i), { target: { value: 'dc_secret' } });
    fireEvent.change(screen.getByLabelText('Your Bitbucket username'), { target: { value: ' jsmith ' } });
    await settleLookup();
    expect(mockListRemoteBranches).toHaveBeenLastCalledWith(
      { provider: 'bitbucket-datacenter', remoteUrl: DATA_CENTER_URL, token: 'dc_secret', accountUsername: 'jsmith' },
      expect.any(AbortSignal),
    );

    fireEvent.click(screen.getByRole('button', { name: /^connect$/i }));
    await waitFor(() =>
      expect(mockConnectRepository).toHaveBeenCalledWith(PROJECT_ID, {
        provider: 'bitbucket-datacenter',
        remoteUrl: DATA_CENTER_URL,
        token: 'dc_secret',
        accountUsername: 'jsmith',
      }),
    );
  });

  test('sends nothing for a personal token until its username is given', async () => {
    renderDialog('connect');
    fireEvent.change(screen.getByLabelText(/remote url/i), { target: { value: DATA_CENTER_URL } });
    fireEvent.change(screen.getByLabelText(/^access token$/i), { target: { value: 'dc_secret' } });
    await settleLookup();
    fireEvent.click(screen.getByRole('button', { name: /^connect$/i }));
    await act(async () => {
      jest.advanceTimersByTime(0);
    });

    expect(mockListRemoteBranches).not.toHaveBeenCalled();
    expect(mockConnectRepository).not.toHaveBeenCalled();
  });

  test('initializes on Data Center without a username for a project or repository token', async () => {
    renderDialog('initialize');
    fireEvent.change(screen.getByLabelText(/remote url/i), { target: { value: DATA_CENTER_URL } });
    fireEvent.click(screen.getByRole('radio', { name: 'Project or repository token' }));
    fireEvent.change(screen.getByLabelText(/^access token$/i), { target: { value: 'dc_secret' } });
    fireEvent.click(screen.getByRole('button', { name: /initialize & publish/i }));

    await waitFor(() =>
      expect(mockInitializeRepository).toHaveBeenCalledWith(PROJECT_ID, {
        provider: 'bitbucket-datacenter',
        remoteUrl: DATA_CENTER_URL,
        token: 'dc_secret',
      }),
    );
  });

  test('says beside the URL field, once it is left, that a Data Center URL must be a clone URL', async () => {
    renderDialog('connect');
    chooseProvider('bitbucket-datacenter');
    const remoteUrl = screen.getByLabelText(/remote url/i);
    fireEvent.change(remoteUrl, { target: { value: 'https://bitbucket.example.com/projects/DOCS/repos/handbook' } });
    expect(remoteUrl).not.toHaveAccessibleDescription();

    fireEvent.blur(remoteUrl);

    expect(remoteUrl).toHaveAccessibleDescription(/clone URL looks like https:\/\/bitbucket\.example\.com\/scm\/PROJECT\/repo\.git/);
    expect(remoteUrl).toHaveAttribute('aria-invalid', 'true');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();

    fireEvent.change(remoteUrl, { target: { value: DATA_CENTER_URL } });
    expect(remoteUrl).not.toHaveAccessibleDescription();
  });

  test('a submit with a URL the server could not read a Data Center server from shows why and sends nothing', async () => {
    renderDialog('connect');
    chooseProvider('bitbucket-datacenter');
    fireEvent.click(screen.getByRole('radio', { name: 'Project or repository token' }));
    const remoteUrl = screen.getByLabelText(/remote url/i);
    fireEvent.change(remoteUrl, { target: { value: 'https://bitbucket.example.com/projects/DOCS/repos/handbook' } });
    fireEvent.change(screen.getByLabelText(/^access token$/i), { target: { value: 'dc_secret' } });
    fireEvent.click(screen.getByRole('button', { name: /^connect$/i }));
    await act(async () => {
      jest.advanceTimersByTime(0);
    });

    expect(remoteUrl).toHaveAccessibleDescription(/clone URL looks like/);
    expect(mockConnectRepository).not.toHaveBeenCalled();
    expect(mockListRemoteBranches).not.toHaveBeenCalled();
  });

  test.each([
    ['not_bitbucket_datacenter_server', /didn't identify itself as Bitbucket Data Center/],
    ['remote_address_not_permitted', /not one this service may reach/],
    ['datacenter_servers_disabled', /administrator has turned off/],
  ])('explains a connect refused with %s', async (code, wording) => {
    mockConnectRepository.mockRejectedValue(new ApiError(422, code, 'server prose'));
    renderDialog('connect');
    fireEvent.change(screen.getByLabelText(/remote url/i), { target: { value: DATA_CENTER_URL } });
    fireEvent.click(screen.getByRole('radio', { name: 'Project or repository token' }));
    fireEvent.change(screen.getByLabelText(/^access token$/i), { target: { value: 'dc_secret' } });
    await settleLookup();
    fireEvent.click(screen.getByRole('button', { name: /^connect$/i }));

    expect(await screen.findByRole('alert')).toHaveTextContent(wording);
  });

  test('selects Bitbucket Cloud from a pasted bitbucket.org URL', async () => {
    renderDialog('connect');
    fireEvent.change(screen.getByLabelText(/remote url/i), { target: { value: 'https://bitbucket.org/workspace/repo.git' } });

    expect(providerSelect()).toHaveTextContent(/^Bitbucket Cloud$/);
  });

  test('keeps a provider the user picked, whatever URL is pasted afterwards', async () => {
    renderDialog('connect');
    chooseProvider('bitbucket-datacenter');
    fireEvent.change(screen.getByLabelText(/remote url/i), { target: { value: 'https://bitbucket.org/workspace/repo.git' } });

    expect(providerSelect()).toHaveTextContent(/^Bitbucket Data Center$/);
  });

  test('does not send a username typed for Data Center after switching to Bitbucket Cloud', async () => {
    renderDialog('connect');
    chooseProvider('bitbucket-datacenter');
    fireEvent.change(screen.getByLabelText('Your Bitbucket username'), { target: { value: 'jsmith' } });
    chooseProvider('bitbucket');
    fireEvent.change(screen.getByLabelText(/remote url/i), { target: { value: 'https://bitbucket.org/workspace/repo.git' } });
    fireEvent.change(screen.getByLabelText(/^access token$/i), { target: { value: 'bb_secret' } });
    fireEvent.click(screen.getByRole('button', { name: /^connect$/i }));

    await waitFor(() =>
      expect(mockConnectRepository).toHaveBeenCalledWith(PROJECT_ID, {
        provider: 'bitbucket',
        remoteUrl: 'https://bitbucket.org/workspace/repo.git',
        token: 'bb_secret',
      }),
    );
  });
});

describe('ConnectOrInitializeDialog providers this server limits', () => {
  test('offers Data Center only as a disabled option saying it is turned off, so nothing can be typed for it', async () => {
    mockGetGitProviders.mockResolvedValue({
      providers: [{ provider: 'bitbucket-datacenter', available: false, reason: 'datacenter_servers_disabled' }],
    });
    renderDialog('connect');

    await settleProviders();
    openOptions(providerSelect());
    expect(screen.getByRole('option', { name: 'Bitbucket Data Center (turned off on this server)' })).toBeDisabled();
  });

  test('does not follow a pasted /scm/ URL to a provider this server turned off', async () => {
    mockGetGitProviders.mockResolvedValue({
      providers: [{ provider: 'bitbucket-datacenter', available: false, reason: 'datacenter_servers_disabled' }],
    });
    renderDialog('connect');
    await settleProviders();

    fireEvent.change(screen.getByLabelText(/remote url/i), { target: { value: 'https://bitbucket.example.com/scm/docs/handbook.git' } });

    expect(providerSelect()).toHaveTextContent(/^Choose the provider$/);
    expect(providerSelect()).not.toHaveTextContent(/Bitbucket Data Center/);
  });

  test('stops following a pasted /scm/ URL once the answer saying that provider is turned off arrives', async () => {
    const answer = deferred();
    mockGetGitProviders.mockReturnValue(answer.promise);
    renderDialog('connect');

    fireEvent.change(screen.getByLabelText(/remote url/i), { target: { value: 'https://bitbucket.example.com/scm/docs/handbook.git' } });
    expect(providerSelect()).toHaveTextContent(/^Bitbucket Data Center$/);

    await act(async () => {
      answer.resolve({
        providers: [{ provider: 'bitbucket-datacenter', available: false, reason: 'datacenter_servers_disabled' }],
      });
      await answer.promise;
    });
    expect(providerSelect()).toHaveTextContent(/^Choose the provider$/);
  });

  test('offers every provider when the availability read fails', async () => {
    mockGetGitProviders.mockRejectedValue(new TypeError('Failed to fetch'));
    renderDialog('connect');
    await settleProviders();

    const options = openOptions(providerSelect());
    expect(options).toHaveLength(4);
    for (const option of options) expect(option).toBeEnabled();
  });
});

describe('ConnectOrInitializeDialog error placement', () => {
  test('shows a lookup refusal and a submit refusal in the same region, directly above the action buttons', async () => {
    mockListRemoteBranches.mockRejectedValueOnce(new ApiError(401, 'authentication_failed', 'nope'));
    renderDialog('connect');
    fillForm();
    await settleLookup();

    const lookupAlert = await screen.findByRole('alert');
    expect(lookupAlert.nextElementSibling).toContainElement(screen.getByRole('button', { name: /^connect$/i }));

    mockConnectRepository.mockRejectedValueOnce(new ApiError(409, 'already_connected', 'nope'));
    fireEvent.change(screen.getByLabelText(/^access token$/i), { target: { value: 'ghp_other' } });
    fireEvent.click(screen.getByRole('button', { name: /^connect$/i }));

    await waitFor(() => expect(mockConnectRepository).toHaveBeenCalled());
    const alerts = await screen.findAllByRole('alert');
    expect(alerts).toHaveLength(1);
    expect(alerts[0].nextElementSibling).toContainElement(screen.getByRole('button', { name: /^connect$/i }));
  });
});

describe('ConnectOrInitializeDialog says what connect does', () => {
  test('promises a link to the branch with the files kept and differences offered as changes, not a publish', () => {
    renderDialog('connect');
    const description = screen.getByText(/Links this project to a branch of an existing remote repository/);
    expect(description).toHaveTextContent(/files stay as they are/);
    expect(description).toHaveTextContent(/commit and push/);
    expect(description).not.toHaveTextContent(/publishing/);
  });
});

/** The submit button of the dialog in the given mode. */
function submitButtonFor(mode: 'connect' | 'initialize') {
  return screen.getByRole('button', { name: mode === 'connect' ? /^connect$/i : /^initialize & publish$/i });
}

describe.each(['connect', 'initialize'] as const)('ConnectOrInitializeDialog token pre-check gate (%s)', (mode) => {
  test('keeps the submit enabled while the token check runs, and a submit made then waits for the answer', async () => {
    const pending = deferred();
    mockListRemoteBranches.mockReturnValue(pending.promise);
    renderDialog(mode);
    fillForm();
    await settleLookup();

    expect(submitButtonFor(mode)).toBeEnabled();
    fireEvent.click(submitButtonFor(mode));
    await act(async () => {
      jest.advanceTimersByTime(0);
    });
    expect(mockConnectRepository).not.toHaveBeenCalled();
    expect(mockInitializeRepository).not.toHaveBeenCalled();

    await act(async () => {
      pending.resolve({ defaultBranch: null, branches: [] });
    });

    const submitted = mode === 'connect' ? mockConnectRepository : mockInitializeRepository;
    await waitFor(() => expect(submitted).toHaveBeenCalledTimes(1));
  });

  test('a submit made right after typing, before the check started, is not lost', async () => {
    renderDialog(mode);
    fillForm();
    fireEvent.blur(screen.getByLabelText(/^access token$/i));
    fireEvent.click(submitButtonFor(mode));

    const submitted = mode === 'connect' ? mockConnectRepository : mockInitializeRepository;
    await waitFor(() => expect(submitted).toHaveBeenCalledTimes(1));
    expect(mockListRemoteBranches).toHaveBeenCalledTimes(1);
  });

  test('a submit that waited for a check which then refused sends nothing and says why', async () => {
    const pending = deferred();
    mockListRemoteBranches.mockReturnValue(pending.promise);
    renderDialog(mode);
    fillForm();
    fireEvent.click(submitButtonFor(mode));

    await act(async () => {
      pending.reject(new ApiError(401, 'authentication_failed', 'nope'));
    });

    expect(await screen.findByRole('alert')).toHaveTextContent('The token was rejected');
    expect(mockConnectRepository).not.toHaveBeenCalled();
    expect(mockInitializeRepository).not.toHaveBeenCalled();
    expect(submitButtonFor(mode)).toBeDisabled();
  });

  test.each([
    ['a rejected token', new ApiError(401, 'authentication_failed', 'nope')],
    ['a token without access', new ApiError(422, 'remote_access_denied', 'nope')],
    ['a missing repository', new ApiError(422, 'remote_repository_not_found', 'nope')],
    ['a host the server may not reach', new ApiError(422, 'remote_host_not_allowed', 'nope')],
  ])('keeps the submit disabled after the check reports %s, keeping what was typed', async (_label, refusal) => {
    mockListRemoteBranches.mockRejectedValue(refusal);
    renderDialog(mode);
    fillForm({ branch: 'release' });
    await settleLookup();

    expect(submitButtonFor(mode)).toBeDisabled();
    expect(screen.getByLabelText(/remote url/i)).toHaveValue(REMOTE_URL);
    expect(screen.getByLabelText(/^access token$/i)).toHaveValue('ghp_secret');
    expect(screen.getByLabelText(/branch/i)).toHaveValue('release');
  });

  test.each([
    ['a host the server may not reach', new ApiError(422, 'remote_host_not_allowed', 'nope')],
    ['an address the server may not reach', new ApiError(422, 'remote_address_not_permitted', 'nope')],
    ['a server that is not Bitbucket Data Center', new ApiError(422, 'not_bitbucket_datacenter_server', 'nope')],
    ['Data Center servers being turned off', new ApiError(422, 'datacenter_servers_disabled', 'nope')],
    ['a rejected token', new ApiError(401, 'authentication_failed', 'nope')],
  ])('gives the disabled submit the reason shown above the buttons after %s, never a generic "refused them"', async (_label, refusal) => {
    mockListRemoteBranches.mockRejectedValue(refusal);
    renderDialog(mode);
    fillForm();
    await settleLookup();

    const reason = tooltipOf(submitButtonFor(mode));
    expect(reason).toBe(describeRemoteLookupFailure(refusal, REMOTE_URL));
    expect(reason).not.toMatch(/refused them/);
    expect(screen.getAllByRole('alert').some((alert) => alert.textContent?.includes(reason))).toBe(true);
  });

  test('re-enables the submit as soon as the token is edited after a refused check', async () => {
    mockListRemoteBranches.mockRejectedValue(new ApiError(401, 'authentication_failed', 'nope'));
    renderDialog(mode);
    fillForm();
    await settleLookup();
    expect(submitButtonFor(mode)).toBeDisabled();

    fireEvent.change(screen.getByLabelText(/^access token$/i), { target: { value: 'ghp_corrected' } });

    expect(submitButtonFor(mode)).toBeEnabled();
  });

  test('still allows submitting after a check that never reached the server', async () => {
    mockListRemoteBranches.mockRejectedValue(new TypeError('Failed to fetch'));
    renderDialog(mode);
    fillForm();
    await settleLookup();

    expect(submitButtonFor(mode)).toBeEnabled();
  });
});

/** Opens the button's tooltip the way a keyboard user does and returns its text. */
async function reasonOf(button: HTMLElement): Promise<string> {
  fireEvent.keyDown(document.body, { key: 'Tab' });
  await act(async () => button.focus());
  return screen.getByRole('tooltip').textContent ?? '';
}

describe('ConnectOrInitializeDialog on a repository that already has commits', () => {
  test('holds "Initialize & publish", saying why, once the lookup lists branches', async () => {
    mockListRemoteBranches.mockResolvedValue({ defaultBranch: 'main', branches: ['main'] });
    renderDialog('initialize');
    fillForm();
    await settleLookup();

    const submit = submitButtonFor('initialize');
    expect(submit).toHaveAttribute('aria-disabled', 'true');
    expect(await reasonOf(submit)).toMatch(/already has commits.*needs an empty one.*Connect to it instead/);
    fireEvent.click(submit);
    expect(mockInitializeRepository).not.toHaveBeenCalled();
  });

  test('leaves connecting to the same repository available', async () => {
    mockListRemoteBranches.mockResolvedValue({ defaultBranch: 'main', branches: ['main'] });
    renderDialog('connect');
    fillForm();
    await settleLookup();

    expect(submitButtonFor('connect')).not.toHaveAttribute('aria-disabled');
  });

  test('says the same when the server refused an initialize for that reason', async () => {
    renderDialog('initialize');
    fillForm();
    fireEvent.click(submitButtonFor('initialize'));
    await screen.findByRole('status');
    mockGetGitOperation.mockResolvedValue({
      id: 'op1',
      kind: 'INITIALIZE',
      state: 'FAILED',
      progress: 0,
      errorCode: 'remote_already_initialized',
      driftSummary: null,
    });
    await act(async () => {
      jest.advanceTimersByTime(1500);
    });

    expect(await screen.findByRole('alert')).toHaveTextContent(/already has commits.*needs an empty one/);
    expect(screen.queryByText('The initialize failed.')).not.toBeInTheDocument();
  });
});
