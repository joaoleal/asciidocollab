import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { RotateCredentialDialog, ROTATE_KEEPS_WEBHOOK } from '@/components/git/repository-rotate-dialog';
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

function renderDialog(provider: GitProvider | null = 'github', webhookRegistered?: boolean) {
  const onOpenChange = jest.fn();
  const onRotated = jest.fn();
  const view = render(
    <RotateCredentialDialog
      projectId={PROJECT_ID}
      provider={provider}
      webhookRegistered={webhookRegistered}
      open
      onOpenChange={onOpenChange}
      onRotated={onRotated}
    />,
  );
  return { onOpenChange, onRotated, unmount: view.unmount, rerender: view.rerender };
}

const tokenField = () => screen.getByLabelText(/new access token/i);

beforeEach(() => {
  jest.clearAllMocks();
  mockRotateGitCredential.mockResolvedValue({ tokenHint: '…a1b2' });
});

describe('RotateCredentialDialog webhook wording', () => {
  test('says the registered webhook keeps working and that the new token must be allowed to manage it', () => {
    renderDialog('github', true);
    expect(screen.getByRole('dialog')).toHaveAccessibleDescription(expect.stringContaining(ROTATE_KEEPS_WEBHOOK));
  });

  test.each([[false], [undefined]])('says nothing about a webhook when none is known to be registered (%p)', (registered) => {
    renderDialog('github', registered);
    expect(screen.getByRole('dialog')).not.toHaveAccessibleDescription(expect.stringContaining('webhook'));
  });
});

describe('RotateCredentialDialog submission', () => {
  test('on a verified rotation, closes and hands the returned hint (never the token) to the page', async () => {
    const { onOpenChange, onRotated } = renderDialog();
    fireEvent.change(tokenField(), { target: { value: 'ghp_new_secret_value' } });
    fireEvent.click(screen.getByRole('button', { name: /^rotate credential$/i }));

    await waitFor(() =>
      expect(mockRotateGitCredential).toHaveBeenCalledWith(PROJECT_ID, { token: 'ghp_new_secret_value' }),
    );
    await waitFor(() => expect(onRotated).toHaveBeenCalledWith('…a1b2'));
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  test('passes on a missing hint as null', async () => {
    mockRotateGitCredential.mockResolvedValue({ tokenHint: null });
    const { onRotated } = renderDialog();
    fireEvent.change(tokenField(), { target: { value: 'ghp_new_secret_value' } });
    fireEvent.click(screen.getByRole('button', { name: /^rotate credential$/i }));

    await waitFor(() => expect(onRotated).toHaveBeenCalledWith(null));
  });

  test("names the kind of token the connected provider issues in the token field's placeholder", () => {
    renderDialog('bitbucket-datacenter');
    expect(tokenField()).toHaveAttribute('placeholder', 'HTTP access token');
  });

  test.each<[GitProvider, string]>([
    ['github', 'Personal access token'],
    ['gitlab', 'Personal access token'],
    ['bitbucket', 'API token or access token'],
  ])('uses the %s token wording', (provider, placeholder) => {
    renderDialog(provider);
    expect(tokenField()).toHaveAttribute('placeholder', placeholder);
  });

  test('uses a neutral placeholder while the provider is unknown', () => {
    renderDialog(null);
    expect(tokenField()).toHaveAttribute('placeholder', 'Access token');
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
    const { onRotated } = renderDialog();
    fireEvent.change(tokenField(), { target: { value: 'ghp_typo' } });
    fireEvent.click(screen.getByRole('button', { name: /^rotate credential$/i }));
    await screen.findByRole('alert');

    expect(tokenField()).toBeInTheDocument();
    fireEvent.change(tokenField(), { target: { value: 'ghp_corrected' } });
    // The refusal was about the old token, so it must not stay beside the new one.
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /^rotate credential$/i }));

    await waitFor(() => expect(mockRotateGitCredential).toHaveBeenLastCalledWith(PROJECT_ID, { token: 'ghp_corrected' }));
    await waitFor(() => expect(onRotated).toHaveBeenCalledWith('…a1b2'));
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
    // Cancelling could not take back a rotation the server is already checking.
    expect(screen.getByRole('button', { name: /^cancel$/i })).toBeDisabled();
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
  test('a rotation that resolves after dismissal reports nothing', async () => {
    const pending = deferred();
    mockRotateGitCredential.mockReturnValue(pending.promise);
    const { unmount, onRotated } = renderDialog();
    fireEvent.change(tokenField(), { target: { value: 'ghp_new_secret_value' } });
    fireEvent.click(screen.getByRole('button', { name: /^rotate credential$/i }));
    await waitFor(() => expect(mockRotateGitCredential).toHaveBeenCalled());

    unmount();
    await act(async () => {
      pending.resolve({ tokenHint: '…a1b2' });
    });

    expect(onRotated).not.toHaveBeenCalled();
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
  test('is dismissed with Cancel, as every git dialog that asks for an action is', () => {
    const { onOpenChange } = renderDialog();

    expect(screen.queryByRole('button', { name: /^close$/i })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /^cancel$/i }));

    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  test('stays open when Escape is pressed or a pointer goes down outside it, keeping what was typed', async () => {
    const { onOpenChange } = renderDialog();
    fireEvent.change(tokenField(), { target: { value: 'ghp_new_secret_value' } });

    fireEvent.keyDown(document.body, { key: 'Escape' });
    fireEvent.pointerDown(document.body, { button: 0, ctrlKey: false });

    expect(tokenField()).toHaveValue('ghp_new_secret_value');
    expect(onOpenChange).not.toHaveBeenCalled();
  });

  test('renders nothing while closed', () => {
    render(
      <RotateCredentialDialog projectId={PROJECT_ID} provider="github" open={false} onOpenChange={jest.fn()} onRotated={jest.fn()} />,
    );

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });
});

describe('RotateCredentialDialog token type', () => {
  test.each<GitProvider>(['github', 'gitlab', 'bitbucket'])(
    'asks no token type and no username for a %s connection, whose tokens all sign in alike',
    async (provider) => {
      renderDialog(provider);
      expect(screen.queryByRole('group', { name: 'Token type' })).not.toBeInTheDocument();
      expect(screen.queryByLabelText(/username/i)).not.toBeInTheDocument();

      fireEvent.change(tokenField(), { target: { value: 'new_secret' } });
      fireEvent.click(screen.getByRole('button', { name: /^rotate credential$/i }));

      await waitFor(() => expect(mockRotateGitCredential).toHaveBeenCalledWith(PROJECT_ID, { token: 'new_secret' }));
    },
  );

  test('asks a Data Center connection which token it is, with the same control as the connect dialogs', () => {
    renderDialog('bitbucket-datacenter');
    expect(screen.getByRole('group', { name: 'Token type' })).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: 'Personal token (mine)' })).toBeChecked();
    expect(screen.getByLabelText('Your Bitbucket username')).toBeRequired();
  });

  test('sends the trimmed username with a personal token', async () => {
    renderDialog('bitbucket-datacenter');
    fireEvent.change(tokenField(), { target: { value: 'dc_new_secret' } });
    fireEvent.change(screen.getByLabelText('Your Bitbucket username'), { target: { value: ' jsmith ' } });
    fireEvent.click(screen.getByRole('button', { name: /^rotate credential$/i }));

    await waitFor(() =>
      expect(mockRotateGitCredential).toHaveBeenCalledWith(PROJECT_ID, { token: 'dc_new_secret', accountUsername: 'jsmith' }),
    );
  });

  test('sends nothing for a personal token until its username is given', async () => {
    renderDialog('bitbucket-datacenter');
    fireEvent.change(tokenField(), { target: { value: 'dc_new_secret' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /^rotate credential$/i }));
    });

    expect(mockRotateGitCredential).not.toHaveBeenCalled();
  });

  test('sends no username for a project or repository token, even one typed before switching', async () => {
    renderDialog('bitbucket-datacenter');
    fireEvent.change(screen.getByLabelText('Your Bitbucket username'), { target: { value: 'jsmith' } });
    fireEvent.click(screen.getByRole('radio', { name: 'Project or repository token' }));
    fireEvent.change(tokenField(), { target: { value: 'dc_new_secret' } });
    fireEvent.click(screen.getByRole('button', { name: /^rotate credential$/i }));

    await waitFor(() => expect(mockRotateGitCredential).toHaveBeenCalledWith(PROJECT_ID, { token: 'dc_new_secret' }));
  });

  test('shows no server field: the server is the one the repository URL names', () => {
    renderDialog('bitbucket-datacenter');
    expect(screen.queryByLabelText(/server url/i)).not.toBeInTheDocument();
  });

  test('explains a rotation refused because the server is not Bitbucket, keeping the credential', async () => {
    mockRotateGitCredential.mockRejectedValue(new ApiError(422, 'not_bitbucket_datacenter_server', 'prose'));
    renderDialog('bitbucket-datacenter');
    fireEvent.click(screen.getByRole('radio', { name: 'Project or repository token' }));
    fireEvent.change(tokenField(), { target: { value: 'dc_new_secret' } });
    fireEvent.click(screen.getByRole('button', { name: /^rotate credential$/i }));

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(/didn't identify itself as Bitbucket Data Center/);
    expect(alert).toHaveTextContent('The current credential is unchanged.');
    expect(alert.nextElementSibling).toContainElement(screen.getByRole('button', { name: /^rotate credential$/i }));
  });
});
