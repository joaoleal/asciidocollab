import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { RotateCredentialDialog } from '@/components/git/repository-rotate-dialog';
import { ApiError } from '@/lib/api/transport';
import type { GitProvider } from '@asciidocollab/shared';

/** Placeholder for a deferred handle before its promise executor assigns the real one. */
const noop = () => undefined;

const mockRotateGitCredential = jest.fn();

jest.mock('@/lib/api/git', () => ({
  ...jest.requireActual('@/lib/api/git'),
  rotateGitCredential: (...parameters: unknown[]) => mockRotateGitCredential(...parameters),
}));

const PROJECT_ID = 'proj-1';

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

function renderDialog(provider: GitProvider | null = 'github', serverUrl: string | null = null) {
  const onOpenChange = jest.fn();
  const view = render(
    <RotateCredentialDialog projectId={PROJECT_ID} provider={provider} serverUrl={serverUrl} open onOpenChange={onOpenChange} />,
  );
  return { onOpenChange, unmount: view.unmount, rerender: view.rerender };
}

const tokenField = () => screen.getByLabelText(/new access token/i);

beforeEach(() => {
  jest.clearAllMocks();
  mockRotateGitCredential.mockResolvedValue({ tokenHint: '…a1b2' });
});

describe('RotateCredentialDialog submission', () => {
  test('rotates and shows the returned hint rather than the token', async () => {
    renderDialog();
    fireEvent.change(tokenField(), { target: { value: 'ghp_new_secret_value' } });
    fireEvent.click(screen.getByRole('button', { name: /^rotate credential$/i }));

    await waitFor(() =>
      expect(mockRotateGitCredential).toHaveBeenCalledWith(PROJECT_ID, { token: 'ghp_new_secret_value' }),
    );
    expect(await screen.findByText(/ends in …a1b2/i)).toBeInTheDocument();
    expect(screen.queryByDisplayValue('ghp_new_secret_value')).not.toBeInTheDocument();
  });

  test('names the hint as unknown when the server returns none', async () => {
    mockRotateGitCredential.mockResolvedValue({ tokenHint: null });
    renderDialog();
    fireEvent.change(tokenField(), { target: { value: 'ghp_new_secret_value' } });
    fireEvent.click(screen.getByRole('button', { name: /^rotate credential$/i }));

    expect(await screen.findByText(/ends in an unknown value/i)).toBeInTheDocument();
  });

  test('sends nothing when the form is submitted with an empty token', async () => {
    renderDialog();
    const form = tokenField().closest('form');
    expect(form).not.toBeNull();

    await act(async () => {
      if (form) fireEvent.submit(form);
    });

    expect(mockRotateGitCredential).not.toHaveBeenCalled();
  });

  test('shows the mapped message when the rotation is refused', async () => {
    mockRotateGitCredential.mockRejectedValue(new ApiError(403, 'insufficient_role', 'nope'));
    renderDialog();
    fireEvent.change(tokenField(), { target: { value: 'ghp_new_secret_value' } });
    fireEvent.click(screen.getByRole('button', { name: /^rotate credential$/i }));

    expect(await screen.findByRole('alert')).toHaveTextContent(/owner access to rotate/i);
    expect(screen.getByRole('button', { name: /^rotate credential$/i })).toBeEnabled();
  });

  test('keeps the form usable after a refusal so the token can be corrected and resubmitted', async () => {
    mockRotateGitCredential.mockRejectedValueOnce(new ApiError(404, 'repository_not_connected', 'nope'));
    renderDialog();
    fireEvent.change(tokenField(), { target: { value: 'ghp_typo' } });
    fireEvent.click(screen.getByRole('button', { name: /^rotate credential$/i }));
    await screen.findByRole('alert');

    expect(tokenField()).toBeInTheDocument();
    fireEvent.change(tokenField(), { target: { value: 'ghp_corrected' } });
    fireEvent.click(screen.getByRole('button', { name: /^rotate credential$/i }));

    await waitFor(() => expect(mockRotateGitCredential).toHaveBeenLastCalledWith(PROJECT_ID, { token: 'ghp_corrected' }));
    expect(await screen.findByText(/ends in …a1b2/i)).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  test('keeps the dialog open with the typed token when the repository rejects it', async () => {
    const { onOpenChange } = renderDialog();
    mockRotateGitCredential.mockRejectedValueOnce(new ApiError(401, 'authentication_failed', 'nope'));
    fireEvent.change(tokenField(), { target: { value: 'ghp_expired_token' } });
    fireEvent.click(screen.getByRole('button', { name: /^rotate credential$/i }));

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'The new token was rejected — it may be mistyped or expired. The current credential is unchanged.',
    );
    expect(tokenField()).toHaveValue('ghp_expired_token');
    expect(screen.getByRole('button', { name: /^rotate credential$/i })).toBeEnabled();
    expect(screen.queryByText(/ends in/i)).not.toBeInTheDocument();
    expect(onOpenChange).not.toHaveBeenCalled();
  });

  test('says the token lacks access when the repository refuses it permission', async () => {
    mockRotateGitCredential.mockRejectedValueOnce(new ApiError(422, 'remote_access_denied', 'nope'));
    renderDialog();
    fireEvent.change(tokenField(), { target: { value: 'ghp_read_only' } });
    fireEvent.click(screen.getByRole('button', { name: /^rotate credential$/i }));

    expect(await screen.findByRole('alert')).toHaveTextContent(/doesn't have access to this repository/i);
    expect(tokenField()).toHaveValue('ghp_read_only');
  });

  test('says the token is being checked while the rotation is in flight', async () => {
    const pending = deferred();
    mockRotateGitCredential.mockReturnValueOnce(pending.promise);
    renderDialog();
    fireEvent.change(tokenField(), { target: { value: 'ghp_new_secret_value' } });
    fireEvent.click(screen.getByRole('button', { name: /^rotate credential$/i }));

    expect(await screen.findByRole('button', { name: /checking token/i })).toBeDisabled();
    await act(async () => {
      pending.resolve({ tokenHint: '…a1b2' });
    });
  });

  test('shows a generic message when the request never reaches the server', async () => {
    mockRotateGitCredential.mockRejectedValue(new TypeError('Failed to fetch'));
    renderDialog();
    fireEvent.change(tokenField(), { target: { value: 'ghp_new_secret_value' } });
    fireEvent.click(screen.getByRole('button', { name: /^rotate credential$/i }));

    expect(await screen.findByRole('alert')).toHaveTextContent(/couldn't rotate the credential/i);
  });
});

describe('RotateCredentialDialog rotations that settle after dismissal', () => {
  test('a rotation that resolves after dismissal shows no hint', async () => {
    const pending = deferred();
    mockRotateGitCredential.mockReturnValue(pending.promise);
    const { unmount } = renderDialog();
    fireEvent.change(tokenField(), { target: { value: 'ghp_new_secret_value' } });
    fireEvent.click(screen.getByRole('button', { name: /^rotate credential$/i }));
    await waitFor(() => expect(mockRotateGitCredential).toHaveBeenCalled());

    unmount();
    await act(async () => {
      pending.resolve({ tokenHint: '…a1b2' });
    });

    expect(screen.queryByText(/ends in/i)).not.toBeInTheDocument();
  });

  test('a rotation refused after dismissal shows no error', async () => {
    const pending = deferred();
    mockRotateGitCredential.mockReturnValue(pending.promise);
    const { unmount } = renderDialog();
    fireEvent.change(tokenField(), { target: { value: 'ghp_new_secret_value' } });
    fireEvent.click(screen.getByRole('button', { name: /^rotate credential$/i }));
    await waitFor(() => expect(mockRotateGitCredential).toHaveBeenCalled());

    unmount();
    await act(async () => {
      pending.reject(new ApiError(403, 'insufficient_role', 'nope'));
    });

    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });
});

describe('RotateCredentialDialog dismissal', () => {
  test('asks to close when the Close button is pressed', () => {
    const { onOpenChange } = renderDialog();

    fireEvent.click(screen.getByRole('button', { name: /^close$/i }));

    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  test('stays open when Escape is pressed or a pointer goes down outside it', async () => {
    const { onOpenChange } = renderDialog();
    fireEvent.change(tokenField(), { target: { value: 'ghp_new_secret_value' } });
    fireEvent.click(screen.getByRole('button', { name: /^rotate credential$/i }));
    expect(await screen.findByText(/ends in …a1b2/i)).toBeInTheDocument();

    fireEvent.keyDown(document.body, { key: 'Escape' });
    fireEvent.pointerDown(document.body, { button: 0, ctrlKey: false });

    expect(screen.getByText(/ends in …a1b2/i)).toBeInTheDocument();
    expect(onOpenChange).not.toHaveBeenCalled();
  });

  test('renders nothing while closed', () => {
    render(
      <RotateCredentialDialog projectId={PROJECT_ID} provider="github" serverUrl={null} open={false} onOpenChange={jest.fn()} />,
    );

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });
});

describe('RotateCredentialDialog account username', () => {
  test.each<GitProvider>(['github', 'gitlab', 'bitbucket'])(
    'offers no account username for a %s connection, whose tokens take none',
    async (provider) => {
      renderDialog(provider);
      expect(screen.queryByLabelText(/account username/i)).not.toBeInTheDocument();

      fireEvent.change(tokenField(), { target: { value: 'new_secret' } });
      fireEvent.click(screen.getByRole('button', { name: /^rotate credential$/i }));

      await waitFor(() => expect(mockRotateGitCredential).toHaveBeenCalledWith(PROJECT_ID, { token: 'new_secret' }));
    },
  );

  test("offers the provider's own account-username field for a Bitbucket Data Center connection", () => {
    renderDialog('bitbucket-datacenter');
    const field = screen.getByLabelText(/^account username$/i);
    expect(field).toHaveValue('');
    expect(field).toHaveAccessibleDescription(/personal http access token/i);
  });

  test('sends the trimmed account username with the new token', async () => {
    renderDialog('bitbucket-datacenter');
    fireEvent.change(tokenField(), { target: { value: 'dc_new_secret' } });
    fireEvent.change(screen.getByLabelText(/account username/i), { target: { value: ' jsmith ' } });
    fireEvent.click(screen.getByRole('button', { name: /^rotate credential$/i }));

    await waitFor(() =>
      expect(mockRotateGitCredential).toHaveBeenCalledWith(PROJECT_ID, { token: 'dc_new_secret', accountUsername: 'jsmith' }),
    );
  });

  test('leaves the username out when the field is blank', async () => {
    renderDialog('bitbucket-datacenter');
    fireEvent.change(tokenField(), { target: { value: 'dc_new_secret' } });
    fireEvent.change(screen.getByLabelText(/account username/i), { target: { value: '   ' } });
    fireEvent.click(screen.getByRole('button', { name: /^rotate credential$/i }));

    await waitFor(() => expect(mockRotateGitCredential).toHaveBeenCalledWith(PROJECT_ID, { token: 'dc_new_secret' }));
  });

  test('falls back to an optional username, explaining when it applies, when the provider is unknown', async () => {
    renderDialog(null);
    const field = screen.getByLabelText(/account username/i);
    expect(field).toHaveAccessibleDescription(/bitbucket data center personal/i);

    fireEvent.change(tokenField(), { target: { value: 'dc_new_secret' } });
    fireEvent.change(field, { target: { value: ' jsmith ' } });
    fireEvent.click(screen.getByRole('button', { name: /^rotate credential$/i }));

    await waitFor(() =>
      expect(mockRotateGitCredential).toHaveBeenCalledWith(PROJECT_ID, { token: 'dc_new_secret', accountUsername: 'jsmith' }),
    );
  });
});

describe('RotateCredentialDialog stored Data Center server', () => {
  test('shows the stored server read-only and never sends it, since a rotation keeps it', async () => {
    renderDialog('bitbucket-datacenter', 'https://bitbucket.corp.example/bitbucket');
    const field = screen.getByLabelText('Data Center server URL');
    expect(field).toHaveValue('https://bitbucket.corp.example/bitbucket');
    expect(field).toHaveAttribute('readonly');
    expect(field).toHaveAccessibleDescription(/disconnect and connect again/i);

    fireEvent.change(tokenField(), { target: { value: 'dc_new_secret' } });
    fireEvent.click(screen.getByRole('button', { name: /^rotate credential$/i }));

    await waitFor(() => expect(mockRotateGitCredential).toHaveBeenCalledWith(PROJECT_ID, { token: 'dc_new_secret' }));
  });

  test('shows no server field for a connection that stores none', () => {
    renderDialog('github', null);
    expect(screen.queryByLabelText('Data Center server URL')).not.toBeInTheDocument();
  });

  test('explains a rotation refused because the stored server is not Bitbucket, keeping the credential', async () => {
    mockRotateGitCredential.mockRejectedValue(new ApiError(422, 'not_bitbucket_datacenter_server', 'prose'));
    renderDialog('bitbucket-datacenter', 'https://bitbucket.corp.example');
    fireEvent.change(tokenField(), { target: { value: 'dc_new_secret' } });
    fireEvent.click(screen.getByRole('button', { name: /^rotate credential$/i }));

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(/didn't identify itself as Bitbucket Data Center/);
    expect(alert).toHaveTextContent('The current credential is unchanged.');
  });
});
