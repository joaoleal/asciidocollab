import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ImportRepositoryDialog } from '@/components/git/import-repository-dialog';
import { ApiError } from '@/lib/api/transport';
import { REMOTE_BRANCH_LOOKUP_DEBOUNCE_MS } from '@/hooks/use-remote-branch-lookup';

/** Placeholder for a deferred handle before its promise executor assigns the real one. */
const noop = () => undefined;

const mockImportRepository = jest.fn();
const mockGetGitOperation = jest.fn();
const mockListRemoteBranches = jest.fn();

jest.mock('@/lib/api/git', () => ({
  ...jest.requireActual('@/lib/api/git'),
  importRepository: (...parameters: unknown[]) => mockImportRepository(...parameters),
  getGitOperation: (...parameters: unknown[]) => mockGetGitOperation(...parameters),
  listRemoteBranches: (...parameters: unknown[]) => mockListRemoteBranches(...parameters),
}));

const mockPush = jest.fn();
jest.mock('next/navigation', () => ({
  useRouter: () => ({ push: mockPush }),
}));

jest.useFakeTimers();

/** Executor for a promise that intentionally never settles. */
const NEVER_RESOLVE = () => undefined;

function renderDialog(onOpenChange: (open: boolean) => void = jest.fn()) {
  const view = render(<ImportRepositoryDialog open onOpenChange={onOpenChange} />);
  return { onOpenChange, unmount: view.unmount };
}

/** A never-settling promise plus the handles that settle it, for driving in-flight request states. */
function deferred(): { promise: Promise<unknown>; resolve: (value: unknown) => void; reject: (reason: unknown) => void } {
  let resolve: (value: unknown) => void = noop;
  let reject: (reason: unknown) => void = noop;
  const promise = new Promise<unknown>((resolveIt, rejectIt) => {
    resolve = resolveIt;
    reject = rejectIt;
  });
  promise.catch(() => undefined);
  return { promise, resolve, reject };
}

const providerRadio = (name: RegExp) => screen.getByRole('radio', { name });
const remoteUrlField = () => screen.getByLabelText(/remote url/i);
const tokenField = () => screen.getByLabelText(/token/i);
const submitButton = () => screen.getByRole('button', { name: /^(Start import|Starting…)$/ });

/** Fills the required fields with a valid GitHub import and returns them for reuse. */
function fillValidForm() {
  fireEvent.change(remoteUrlField(), { target: { value: 'https://github.com/acme/handbook.git' } });
  fireEvent.change(tokenField(), { target: { value: 'ghp_super_secret_token' } });
}

const QUEUED_STATUS = { id: 'op1', kind: 'IMPORT', state: 'QUEUED', progress: 0, errorCode: null, driftSummary: null };

beforeEach(() => {
  jest.clearAllMocks();
  mockImportRepository.mockResolvedValue({ operationId: 'op1', projectId: 'proj1' });
  mockGetGitOperation.mockResolvedValue(QUEUED_STATUS);
  // An empty remote by default, so the branch field stays free text unless a test lists branches.
  mockListRemoteBranches.mockResolvedValue({ defaultBranch: null, branches: [] });
});

afterEach(() => {
  jest.clearAllTimers();
});

describe('ImportRepositoryDialog form', () => {
  test('defaults to GitHub selected among the four providers', () => {
    renderDialog();
    expect(providerRadio(/github/i)).toHaveAttribute('aria-checked', 'true');
    expect(providerRadio(/gitlab/i)).toHaveAttribute('aria-checked', 'false');
    expect(providerRadio(/bitbucket cloud/i)).toHaveAttribute('aria-checked', 'false');
    expect(providerRadio(/bitbucket data center/i)).toHaveAttribute('aria-checked', 'false');
  });

  test('renders the token field as a password input', () => {
    renderDialog();
    expect(tokenField()).toHaveAttribute('type', 'password');
  });

  test('disables submit until a remote URL and a token are both present', () => {
    renderDialog();
    expect(submitButton()).toBeDisabled();
    fireEvent.change(remoteUrlField(), { target: { value: 'https://github.com/acme/handbook.git' } });
    expect(submitButton()).toBeDisabled();
    fireEvent.change(tokenField(), { target: { value: 'secret' } });
    expect(submitButton()).toBeEnabled();
  });

  test('switching provider selects it and deselects the others', () => {
    renderDialog();
    fireEvent.click(providerRadio(/gitlab/i));
    expect(providerRadio(/gitlab/i)).toHaveAttribute('aria-checked', 'true');
    expect(providerRadio(/github/i)).toHaveAttribute('aria-checked', 'false');
  });
});

describe('ImportRepositoryDialog submission', () => {
  test('sends the trimmed remote URL, the chosen provider, and the token', async () => {
    renderDialog();
    fillValidForm();
    fireEvent.click(submitButton());
    await waitFor(() =>
      expect(mockImportRepository).toHaveBeenCalledWith({
        provider: 'github',
        remoteUrl: 'https://github.com/acme/handbook.git',
        token: 'ghp_super_secret_token',
        branch: undefined,
      }),
    );
  });

  test('includes a trimmed branch only when one was typed', async () => {
    renderDialog();
    fillValidForm();
    fireEvent.change(screen.getByLabelText(/branch/i), { target: { value: '  develop  ' } });
    fireEvent.click(submitButton());
    await waitFor(() =>
      expect(mockImportRepository).toHaveBeenCalledWith(expect.objectContaining({ branch: 'develop' })),
    );
  });

  test('disables submit while the request is in flight', async () => {
    mockImportRepository.mockReturnValueOnce(new Promise(NEVER_RESOLVE));
    renderDialog();
    fillValidForm();
    fireEvent.click(submitButton());
    const button = await screen.findByRole('button', { name: 'Starting…' });
    expect(button).toBeDisabled();
  });

  test('shows the server refusal and stays on the form when starting the import fails', async () => {
    mockImportRepository.mockRejectedValueOnce(new ApiError(429, 'RATE_LIMITED', 'slow down'));
    renderDialog();
    fillValidForm();
    fireEvent.click(submitButton());
    expect(await screen.findByText(/too many imports recently/i)).toBeInTheDocument();
    expect(remoteUrlField()).toBeInTheDocument();
    expect(mockGetGitOperation).not.toHaveBeenCalled();
  });

  test('treats a 429 with any other code as a rate limit too', async () => {
    mockImportRepository.mockRejectedValueOnce(new ApiError(429, 'too_many_requests', 'slow down'));
    renderDialog();
    fillValidForm();
    fireEvent.click(submitButton());

    expect(await screen.findByText(/too many imports recently/i)).toBeInTheDocument();
  });

  test('asks the author to sign in again when the start is unauthorized', async () => {
    mockImportRepository.mockRejectedValueOnce(new ApiError(401, 'unauthorized', 'no session'));
    renderDialog();
    fillValidForm();
    fireEvent.click(submitButton());

    expect(await screen.findByText('Sign in again to start an import.')).toBeInTheDocument();
  });

  test('shows the server explanation for any other refusal', async () => {
    mockImportRepository.mockRejectedValueOnce(new ApiError(409, 'already_importing', 'An import is already running.'));
    renderDialog();
    fillValidForm();
    fireEvent.click(submitButton());

    expect(await screen.findByText('An import is already running.')).toBeInTheDocument();
  });

  test('falls back to generic wording for a refusal with no explanation of its own', async () => {
    mockImportRepository.mockRejectedValueOnce(new ApiError(500, 'internal_error', '   '));
    renderDialog();
    fillValidForm();
    fireEvent.click(submitButton());

    expect(await screen.findByText('The import could not be started.')).toBeInTheDocument();
  });

  test('falls back to generic wording when the request never reaches the server', async () => {
    mockImportRepository.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    renderDialog();
    fillValidForm();
    fireEvent.click(submitButton());

    expect(await screen.findByText('The import could not be started.')).toBeInTheDocument();
    expect(submitButton()).toBeEnabled();
  });

  test('submitting an empty form starts nothing', async () => {
    renderDialog();
    const form = remoteUrlField().closest('form');
    expect(form).not.toBeNull();

    await act(async () => {
      if (form) fireEvent.submit(form);
    });

    expect(mockImportRepository).not.toHaveBeenCalled();
  });

  test('an import queued after the dialog is gone starts no polling', async () => {
    const pending = deferred();
    mockImportRepository.mockReturnValue(pending.promise);
    const { unmount } = renderDialog();
    fillValidForm();
    fireEvent.click(submitButton());
    await waitFor(() => expect(mockImportRepository).toHaveBeenCalled());

    unmount();
    await act(async () => {
      pending.resolve({ operationId: 'op1', projectId: 'proj1' });
    });

    expect(mockGetGitOperation).not.toHaveBeenCalled();
  });

  test('an import refused after the dialog is gone shows no error', async () => {
    const pending = deferred();
    mockImportRepository.mockReturnValue(pending.promise);
    const { unmount } = renderDialog();
    fillValidForm();
    fireEvent.click(submitButton());
    await waitFor(() => expect(mockImportRepository).toHaveBeenCalled());

    unmount();
    await act(async () => {
      pending.reject(new ApiError(401, 'unauthorized', 'no session'));
    });

    expect(screen.queryByText('Sign in again to start an import.')).not.toBeInTheDocument();
  });
});

describe('ImportRepositoryDialog polling', () => {
  test('polls the returned operation right after the import is queued', async () => {
    renderDialog();
    fillValidForm();
    fireEvent.click(submitButton());
    await waitFor(() => expect(mockGetGitOperation).toHaveBeenCalledWith('proj1', 'op1'));
  });

  test('does not show the token anywhere while the import runs', async () => {
    renderDialog();
    fillValidForm();
    fireEvent.click(submitButton());
    await waitFor(() => expect(mockGetGitOperation).toHaveBeenCalled());
    expect(screen.queryByDisplayValue('ghp_super_secret_token')).not.toBeInTheDocument();
  });

  test('shows progress from the polled status', async () => {
    mockGetGitOperation.mockResolvedValue({ id: 'op1', kind: 'IMPORT', state: 'RUNNING', progress: 42, errorCode: null, driftSummary: null });
    renderDialog();
    fillValidForm();
    fireEvent.click(submitButton());
    await waitFor(() => expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '42'));
  });

  test('keeps polling on an interval while the operation is non-terminal', async () => {
    renderDialog();
    fillValidForm();
    fireEvent.click(submitButton());
    await waitFor(() => expect(mockGetGitOperation).toHaveBeenCalledTimes(1));

    await act(async () => {
      jest.advanceTimersByTime(5000);
    });
    expect(mockGetGitOperation.mock.calls.length).toBeGreaterThan(1);
  });

  test('stops polling and routes to the new project once the import succeeds', async () => {
    renderDialog();
    fillValidForm();
    fireEvent.click(submitButton());
    await waitFor(() => expect(mockGetGitOperation).toHaveBeenCalledTimes(1));

    mockGetGitOperation.mockResolvedValue({ id: 'op1', kind: 'IMPORT', state: 'SUCCEEDED', progress: 100, errorCode: null, driftSummary: null });
    await act(async () => {
      jest.advanceTimersByTime(5000);
    });
    await waitFor(() => expect(mockPush).toHaveBeenCalledWith('/dashboard/projects/proj1'));

    const callsAtSuccess = mockGetGitOperation.mock.calls.length;
    await act(async () => {
      jest.advanceTimersByTime(10_000);
    });
    expect(mockGetGitOperation.mock.calls.length).toBe(callsAtSuccess);
  });

  test('stops polling and explains an authentication failure', async () => {
    renderDialog();
    fillValidForm();
    fireEvent.click(submitButton());
    await waitFor(() => expect(mockGetGitOperation).toHaveBeenCalledTimes(1));

    mockGetGitOperation.mockResolvedValue({
      id: 'op1',
      kind: 'IMPORT',
      state: 'FAILED',
      progress: 60,
      errorCode: 'authentication_failed',
    });
    await act(async () => {
      jest.advanceTimersByTime(5000);
    });

    expect(await screen.findByText(/token was rejected/i)).toBeInTheDocument();
    const callsAtFailure = mockGetGitOperation.mock.calls.length;
    await act(async () => {
      jest.advanceTimersByTime(10_000);
    });
    expect(mockGetGitOperation.mock.calls.length).toBe(callsAtFailure);
  });

  test('reports an aborted import', async () => {
    renderDialog();
    fillValidForm();
    fireEvent.click(submitButton());
    await waitFor(() => expect(mockGetGitOperation).toHaveBeenCalledTimes(1));

    mockGetGitOperation.mockResolvedValue({ id: 'op1', kind: 'IMPORT', state: 'ABORTED', progress: 10, errorCode: null, driftSummary: null });
    await act(async () => {
      jest.advanceTimersByTime(5000);
    });

    expect(await screen.findByText(/import was aborted/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(mockPush).not.toHaveBeenCalled();
  });

  test('shows a neutral working label for a progress state it has no wording for', async () => {
    mockGetGitOperation.mockResolvedValue({
      id: 'op1',
      kind: 'IMPORT',
      state: 'PREPARING',
      progress: 12,
      errorCode: null,
      driftSummary: null,
    });
    renderDialog();
    fillValidForm();
    fireEvent.click(submitButton());

    expect(await screen.findByText(/working…\s*12%/i)).toBeInTheDocument();
  });

  test('falls back to generic wording for a failure code it has no message for', async () => {
    renderDialog();
    fillValidForm();
    fireEvent.click(submitButton());
    await waitFor(() => expect(mockGetGitOperation).toHaveBeenCalledTimes(1));

    mockGetGitOperation.mockResolvedValue({
      id: 'op1',
      kind: 'IMPORT',
      state: 'FAILED',
      progress: 60,
      errorCode: 'some_new_code',
      driftSummary: null,
    });
    await act(async () => {
      jest.advanceTimersByTime(5000);
    });

    expect(await screen.findByText('The import failed.')).toBeInTheDocument();
  });

  test('closing after a failed import asks to close', async () => {
    const { onOpenChange } = renderDialog();
    fillValidForm();
    fireEvent.click(submitButton());
    await waitFor(() => expect(mockGetGitOperation).toHaveBeenCalledTimes(1));

    mockGetGitOperation.mockResolvedValue({
      id: 'op1',
      kind: 'IMPORT',
      state: 'FAILED',
      progress: 60,
      errorCode: 'repository_unreachable',
      driftSummary: null,
    });
    await act(async () => {
      jest.advanceTimersByTime(5000);
    });
    await screen.findByText(/could not be reached/i);

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));

    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  test('closing while the import is still running asks to close', async () => {
    const { onOpenChange } = renderDialog();
    fillValidForm();
    fireEvent.click(submitButton());
    await screen.findByRole('status');

    fireEvent.click(screen.getByRole('button', { name: 'Close' }));

    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  test('a poll that answers after the dialog is gone routes nowhere', async () => {
    const pending = deferred();
    mockGetGitOperation.mockReturnValue(pending.promise);
    const { unmount } = renderDialog();
    fillValidForm();
    fireEvent.click(submitButton());
    await waitFor(() => expect(mockGetGitOperation).toHaveBeenCalled());

    unmount();
    await act(async () => {
      pending.resolve({ id: 'op1', kind: 'IMPORT', state: 'SUCCEEDED', progress: 100, errorCode: null, driftSummary: null });
    });

    expect(mockPush).not.toHaveBeenCalled();
  });
});

/** Fails the polled operation with `errorCode` on the next poll tick. */
async function failPolledOperation(errorCode: string | null, state: 'FAILED' | 'ABORTED' = 'FAILED') {
  await waitFor(() => expect(mockGetGitOperation).toHaveBeenCalledTimes(1));
  mockGetGitOperation.mockResolvedValue({ id: 'op1', kind: 'IMPORT', state, progress: 60, errorCode, driftSummary: null });
  await act(async () => {
    jest.advanceTimersByTime(5000);
  });
}

describe('ImportRepositoryDialog retry after a failed import', () => {
  test('returns to the form with the failure above it instead of a dead end', async () => {
    renderDialog();
    fillValidForm();
    fireEvent.click(submitButton());
    await failPolledOperation('authentication_failed');

    expect(await screen.findByRole('alert')).toHaveTextContent('The token was rejected. Check it and try again.');
    expect(remoteUrlField()).toBeInTheDocument();
    expect(submitButton()).toBeInTheDocument();
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });

  test('keeps the provider, remote URL and branch that were submitted', async () => {
    renderDialog();
    fireEvent.click(providerRadio(/gitlab/i));
    fillValidForm();
    fireEvent.change(screen.getByLabelText(/branch/i), { target: { value: 'develop' } });
    fireEvent.click(submitButton());
    await failPolledOperation('repository_unreachable');

    await screen.findByRole('alert');
    expect(providerRadio(/gitlab/i)).toHaveAttribute('aria-checked', 'true');
    expect(remoteUrlField()).toHaveValue('https://github.com/acme/handbook.git');
    expect(screen.getByLabelText(/branch/i)).toHaveValue('develop');
  });

  test('keeps the token too, so the import can be resubmitted without retyping anything', async () => {
    renderDialog();
    fillValidForm();
    fireEvent.click(submitButton());
    await failPolledOperation('authentication_failed');

    await screen.findByRole('alert');
    expect(tokenField()).toHaveValue('ghp_super_secret_token');
    expect(screen.queryByText(/enter the access token again/i)).not.toBeInTheDocument();
    expect(submitButton()).toBeEnabled();
  });

  test('keeps the token when starting the import is refused', async () => {
    mockImportRepository.mockRejectedValueOnce(new ApiError(500, 'GIT_IMPORT_FAILED', 'The import could not be started'));
    renderDialog();
    fillValidForm();
    fireEvent.click(submitButton());

    await screen.findByRole('alert');
    expect(tokenField()).toHaveValue('ghp_super_secret_token');
    expect(remoteUrlField()).toHaveValue('https://github.com/acme/handbook.git');
  });

  test('lets the author correct the URL, re-enter the token and resubmit', async () => {
    renderDialog();
    fillValidForm();
    fireEvent.click(submitButton());
    await failPolledOperation('repository_unreachable');
    await screen.findByRole('alert');

    mockImportRepository.mockResolvedValueOnce({ operationId: 'op2', projectId: 'proj2' });
    mockGetGitOperation.mockResolvedValue({ ...QUEUED_STATUS, id: 'op2' });
    fireEvent.change(remoteUrlField(), { target: { value: 'https://github.com/acme/handbook-v2.git' } });
    fireEvent.change(tokenField(), { target: { value: 'ghp_corrected_token' } });
    fireEvent.click(submitButton());

    await waitFor(() =>
      expect(mockImportRepository).toHaveBeenLastCalledWith({
        provider: 'github',
        remoteUrl: 'https://github.com/acme/handbook-v2.git',
        token: 'ghp_corrected_token',
        branch: undefined,
      }),
    );
    await waitFor(() => expect(mockGetGitOperation).toHaveBeenCalledWith('proj2', 'op2'));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  test('names the refused host when the server is not allowed to reach it', async () => {
    renderDialog();
    fireEvent.change(remoteUrlField(), { target: { value: 'https://git.internal.example/team/notes.git' } });
    fireEvent.change(tokenField(), { target: { value: 'secret' } });
    fireEvent.click(submitButton());
    await failPolledOperation('remote_host_not_allowed');

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'This server is not allowed to reach git.internal.example. Ask an administrator to add the host to the git egress allowlist.',
    );
    expect(screen.queryByText(/could not be reached/i)).not.toBeInTheDocument();
  });

  test('returns to the form after an aborted import too', async () => {
    renderDialog();
    fillValidForm();
    fireEvent.click(submitButton());
    await failPolledOperation(null, 'ABORTED');

    expect(await screen.findByRole('alert')).toHaveTextContent('The import was aborted.');
    expect(remoteUrlField()).toHaveValue('https://github.com/acme/handbook.git');
    expect(tokenField()).toHaveValue('ghp_super_secret_token');
  });
});

/** Lets the branch lookup's debounce elapse and its request settle. */
async function settleLookup() {
  await act(async () => {
    jest.advanceTimersByTime(600);
  });
}

describe('ImportRepositoryDialog branch lookup', () => {
  test("offers the remote's branches as a searchable select pre-set to its default", async () => {
    mockListRemoteBranches.mockResolvedValue({ defaultBranch: 'trunk', branches: ['release', 'trunk'] });
    renderDialog();
    fillValidForm();
    await settleLookup();

    const branch = screen.getByRole('combobox', { name: /branch/i });
    expect(branch).toHaveValue('trunk');
    fireEvent.change(branch, { target: { value: 'rel' } });
    fireEvent.click(screen.getByRole('option', { name: 'release' }));
    fireEvent.click(submitButton());

    await waitFor(() =>
      expect(mockImportRepository).toHaveBeenCalledWith({
        provider: 'github',
        remoteUrl: 'https://github.com/acme/handbook.git',
        token: 'ghp_super_secret_token',
        branch: 'release',
      }),
    );
  });

  test('keeps a typed branch the remote has, rather than replacing it with the default', async () => {
    mockListRemoteBranches.mockResolvedValue({ defaultBranch: 'trunk', branches: ['release', 'trunk'] });
    renderDialog();
    fillValidForm();
    fireEvent.change(screen.getByLabelText(/branch/i), { target: { value: 'release' } });
    await settleLookup();

    expect(screen.getByRole('combobox', { name: /branch/i })).toHaveValue('release');
  });

  test('flags a token lacking access to the repository before the import is started', async () => {
    mockListRemoteBranches.mockRejectedValue(new ApiError(422, 'remote_access_denied', 'nope'));
    renderDialog();
    fillValidForm();
    await settleLookup();

    expect(await screen.findByText(/doesn't have access to this repository/i)).toBeInTheDocument();
    expect(mockImportRepository).not.toHaveBeenCalled();
  });

  test('flags a missing repository before the import is started', async () => {
    mockListRemoteBranches.mockRejectedValue(new ApiError(422, 'remote_repository_not_found', 'nope'));
    renderDialog();
    fillValidForm();
    await settleLookup();

    expect(await screen.findByText(/no repository was found at this url/i)).toBeInTheDocument();
  });
});

describe('ImportRepositoryDialog token pre-check gate', () => {
  test('holds Start import while the token check is in flight, and releases it once the check succeeds', async () => {
    const pending = deferred();
    mockListRemoteBranches.mockReturnValue(pending.promise);
    renderDialog();
    fillValidForm();
    await settleLookup();

    expect(screen.getByText(/checking the token/i)).toBeInTheDocument();
    expect(submitButton()).toBeDisabled();

    await act(async () => {
      pending.resolve({ defaultBranch: 'main', branches: ['main'] });
    });

    expect(submitButton()).toBeEnabled();
  });

  test.each([
    ['a rejected token', new ApiError(401, 'authentication_failed', 'nope')],
    ['a token without access', new ApiError(422, 'remote_access_denied', 'nope')],
    ['a missing repository', new ApiError(422, 'remote_repository_not_found', 'nope')],
    ['a host the server may not reach', new ApiError(422, 'remote_host_not_allowed', 'nope')],
  ])('keeps Start import disabled after the check reports %s', async (_label, refusal) => {
    mockListRemoteBranches.mockRejectedValue(refusal);
    renderDialog();
    fillValidForm();
    await settleLookup();

    expect(submitButton()).toBeDisabled();
    fireEvent.click(submitButton());
    expect(mockImportRepository).not.toHaveBeenCalled();
  });

  test.each([
    ['the remote URL', () => fireEvent.change(remoteUrlField(), { target: { value: 'https://github.com/acme/manual.git' } })],
    ['the token', () => fireEvent.change(tokenField(), { target: { value: 'ghp_corrected_token' } })],
    ['the provider', () => fireEvent.click(providerRadio(/gitlab/i))],
  ])('re-enables Start import as soon as %s is edited after a refused check', async (_label, edit) => {
    mockListRemoteBranches.mockRejectedValue(new ApiError(401, 'authentication_failed', 'nope'));
    renderDialog();
    fillValidForm();
    await settleLookup();
    expect(submitButton()).toBeDisabled();

    edit();

    expect(submitButton()).toBeEnabled();
  });

  test('re-enables Start import as soon as the account username is edited after a refused check', async () => {
    mockListRemoteBranches.mockRejectedValue(new ApiError(401, 'authentication_failed', 'nope'));
    renderDialog();
    fireEvent.click(providerRadio(/bitbucket data center/i));
    fireEvent.change(remoteUrlField(), { target: { value: 'https://bitbucket.example.com/scm/docs/handbook.git' } });
    fireEvent.change(tokenField(), { target: { value: 'dc_secret' } });
    await settleLookup();
    expect(submitButton()).toBeDisabled();

    fireEvent.change(screen.getByLabelText(/account username/i), { target: { value: 'jsmith' } });

    expect(submitButton()).toBeEnabled();
  });

  test('keeps everything typed in the form while a refused check holds Start import', async () => {
    mockListRemoteBranches.mockRejectedValue(new ApiError(401, 'authentication_failed', 'nope'));
    renderDialog();
    fillValidForm();
    fireEvent.change(screen.getByLabelText(/branch/i), { target: { value: 'release' } });
    await settleLookup();

    expect(submitButton()).toBeDisabled();
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(providerRadio(/github/i)).toHaveAttribute('aria-checked', 'true');
    expect(remoteUrlField()).toHaveValue('https://github.com/acme/handbook.git');
    expect(tokenField()).toHaveValue('ghp_super_secret_token');
    expect(screen.getByLabelText(/branch/i)).toHaveValue('release');
  });

  test.each([
    ['the request never reaching the server', new TypeError('Failed to fetch')],
    ['an unavailable git service', new ApiError(503, 'git_worker_unavailable', 'down')],
    ['a rate-limited lookup', new ApiError(429, 'RATE_LIMITED', 'slow down')],
    ['an unreachable repository', new ApiError(422, 'repository_unreachable', 'timeout')],
  ])('still lets the import start after a check that failed through %s', async (_label, failure) => {
    mockListRemoteBranches.mockRejectedValue(failure);
    renderDialog();
    fillValidForm();
    await settleLookup();

    expect(submitButton()).toBeEnabled();
    fireEvent.click(submitButton());
    await waitFor(() => expect(mockImportRepository).toHaveBeenCalled());
  });
});

describe('ImportRepositoryDialog dismissal', () => {
  test('closes on Cancel without starting an import', () => {
    const { onOpenChange } = renderDialog();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(mockImportRepository).not.toHaveBeenCalled();
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  test('stays open on Escape', () => {
    const { onOpenChange } = renderDialog();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onOpenChange).not.toHaveBeenCalled();
  });

  test('stays open on a pointer-down outside it', async () => {
    const { onOpenChange } = renderDialog();
    // Radix attaches its outside-pointer listener on a 0ms timeout; let it register under the
    // suite's fake timers.
    await act(async () => {
      jest.advanceTimersByTime(0);
    });
    fireEvent(document.body, new MouseEvent('pointerdown', { bubbles: true, cancelable: true }));
    fireEvent.click(document.body);
    expect(onOpenChange).not.toHaveBeenCalled();
  });

  test('offers Close instead of Cancel once the import is queued, since it keeps running regardless', async () => {
    renderDialog();
    fillValidForm();
    fireEvent.click(submitButton());
    await waitFor(() => expect(mockGetGitOperation).toHaveBeenCalled());
    expect(screen.getByRole('button', { name: 'Close' })).toBeEnabled();
    expect(screen.queryByRole('button', { name: 'Cancel' })).not.toBeInTheDocument();
  });
});

describe('ImportRepositoryDialog token secrecy', () => {
  test('never logs the token to the console', async () => {
    const logSpy = jest.spyOn(console, 'log').mockImplementation(() => undefined);
    const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => undefined);

    renderDialog();
    fillValidForm();
    fireEvent.click(submitButton());
    await waitFor(() => expect(mockGetGitOperation).toHaveBeenCalled());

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

  test('never writes the token to localStorage or sessionStorage', async () => {
    const localSetSpy = jest.spyOn(Storage.prototype, 'setItem');
    renderDialog();
    fillValidForm();
    fireEvent.click(submitButton());
    await waitFor(() => expect(mockGetGitOperation).toHaveBeenCalled());

    for (const call of localSetSpy.mock.calls) {
      expect(call.join(' ')).not.toContain('ghp_super_secret_token');
    }
    localSetSpy.mockRestore();
  });
});

describe('ImportRepositoryDialog Bitbucket Cloud and Data Center', () => {
  const DATA_CENTER_URL = 'https://bitbucket.example.com/scm/docs/handbook.git';

  test('imports from Data Center with the username behind a personal token', async () => {
    renderDialog();
    fireEvent.change(remoteUrlField(), { target: { value: DATA_CENTER_URL } });
    expect(providerRadio(/bitbucket data center/i)).toHaveAttribute('aria-checked', 'true');
    expect(remoteUrlField()).toHaveAttribute('placeholder', expect.stringContaining('/scm/'));

    fireEvent.change(screen.getByLabelText(/^access token$/i), { target: { value: 'dc_secret' } });
    fireEvent.change(screen.getByLabelText(/account username/i), { target: { value: 'jsmith' } });
    fireEvent.click(submitButton());

    await waitFor(() =>
      expect(mockImportRepository).toHaveBeenCalledWith({
        provider: 'bitbucket-datacenter',
        remoteUrl: DATA_CENTER_URL,
        token: 'dc_secret',
        accountUsername: 'jsmith',
        serverUrl: 'https://bitbucket.example.com',
        branch: undefined,
      }),
    );
  });

  test('pre-fills the Data Center server URL from the pasted clone URL and sends what the user edits it to', async () => {
    renderDialog();
    fireEvent.change(remoteUrlField(), {
      target: { value: 'https://git.corp.example:7990/bitbucket/scm/DOCS/handbook.git' },
    });
    const serverField = screen.getByLabelText('Data Center server URL');
    expect(serverField).toHaveValue('https://git.corp.example:7990/bitbucket');

    fireEvent.change(serverField, { target: { value: 'https://git.corp.example:7990/bitbucket/' } });
    fireEvent.change(tokenField(), { target: { value: 'dc_secret' } });
    fireEvent.click(submitButton());

    await waitFor(() =>
      expect(mockImportRepository).toHaveBeenCalledWith(
        expect.objectContaining({ serverUrl: 'https://git.corp.example:7990/bitbucket/' }),
      ),
    );
  });

  test('asks for no server URL for a provider whose server is fixed', () => {
    renderDialog();
    fireEvent.change(remoteUrlField(), { target: { value: 'https://bitbucket.org/workspace/repo.git' } });

    expect(screen.queryByLabelText('Data Center server URL')).not.toBeInTheDocument();
  });

  test.each([
    ['not_bitbucket_datacenter_server', /didn't identify itself as Bitbucket Data Center/],
    ['remote_address_not_permitted', /not one this service may reach/],
    ['datacenter_servers_disabled', /administrator has turned off/],
  ])('explains a Data Center import that failed with %s', async (code, wording) => {
    renderDialog();
    fireEvent.change(remoteUrlField(), { target: { value: DATA_CENTER_URL } });
    fireEvent.change(tokenField(), { target: { value: 'dc_secret' } });
    fireEvent.click(submitButton());
    await waitFor(() => expect(mockGetGitOperation).toHaveBeenCalledTimes(1));

    mockGetGitOperation.mockResolvedValue({ id: 'op1', kind: 'IMPORT', state: 'FAILED', progress: 10, errorCode: code });
    await act(async () => {
      jest.advanceTimersByTime(5000);
    });

    expect(await screen.findByText(wording)).toBeInTheDocument();
  });

  test('imports from Bitbucket Cloud, detected from the URL, without asking for a username', async () => {
    renderDialog();
    fireEvent.change(remoteUrlField(), { target: { value: 'https://bitbucket.org/workspace/repo.git' } });
    expect(providerRadio(/bitbucket cloud/i)).toHaveAttribute('aria-checked', 'true');
    expect(screen.queryByLabelText(/account username/i)).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: /bitbucket cloud/i })).toHaveAttribute(
      'href',
      'https://support.atlassian.com/bitbucket-cloud/docs/create-an-api-token/',
    );

    fireEvent.change(tokenField(), { target: { value: 'bb_secret' } });
    fireEvent.click(submitButton());

    await waitFor(() =>
      expect(mockImportRepository).toHaveBeenCalledWith({
        provider: 'bitbucket',
        remoteUrl: 'https://bitbucket.org/workspace/repo.git',
        token: 'bb_secret',
        branch: undefined,
      }),
    );
  });

  test('keeps a provider the user picked when a URL suggests another', () => {
    renderDialog();
    fireEvent.click(providerRadio(/gitlab/i));
    fireEvent.change(remoteUrlField(), { target: { value: DATA_CENTER_URL } });

    expect(providerRadio(/gitlab/i)).toHaveAttribute('aria-checked', 'true');
  });

  test('looks the branches up with the selected provider', async () => {
    renderDialog();
    fillValidForm();
    await act(async () => {
      jest.advanceTimersByTime(REMOTE_BRANCH_LOOKUP_DEBOUNCE_MS);
    });

    expect(mockListRemoteBranches).toHaveBeenCalledWith(
      { provider: 'github', remoteUrl: 'https://github.com/acme/handbook.git', token: 'ghp_super_secret_token' },
      expect.any(AbortSignal),
    );
  });
});
