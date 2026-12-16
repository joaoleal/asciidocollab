'use client';

/**
 * The "Git Repository" settings section's rotate-credential dialog: replaces the access token
 * stored for a connected repository. Split out of `RepositorySection` so this form and its
 * dialog wrapper live on their own.
 */
import { useEffect, useRef, useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { KeyRound } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { rotateGitCredential, type RotateGitCredentialInput } from '@/lib/api/git';
import { GIT_PROVIDER_DESCRIPTORS, type GitProviderAccountUsernameField } from '@/lib/git/git-provider-descriptors';
import type { GitProvider } from '@asciidocollab/shared';
import { describeRotateFailure } from './repository-error-messages';

const ROTATE_TOKEN_FIELD_ID = 'repository-rotate-token';
const ROTATE_ACCOUNT_USERNAME_FIELD_ID = 'repository-rotate-account-username';
const ROTATE_ACCOUNT_USERNAME_HINT_ID = 'repository-rotate-account-username-hint';
const ROTATE_SERVER_URL_FIELD_ID = 'repository-rotate-server-url';
const ROTATE_SERVER_URL_HINT_ID = 'repository-rotate-server-url-hint';

/**
 * The username field offered when the connected provider is not known (a status that named none):
 * the field stays available, worded for the one provider that uses it, and the server ignores it for
 * any provider whose tokens take no account username.
 */
const UNKNOWN_PROVIDER_ACCOUNT_USERNAME: GitProviderAccountUsernameField = {
  label: 'Account username (optional)',
  hint: 'Only for a Bitbucket Data Center personal HTTP access token: the username it belongs to. Leave blank for any other token.',
};

/**
 * The account-username field to show for the connected provider, or null when its tokens take none.
 *
 * @param provider - The connected provider, or null when the status did not name one.
 * @returns The field's wording, or null to hide it.
 */
function accountUsernameFieldFor(provider: GitProvider | null): GitProviderAccountUsernameField | null {
  return provider === null ? UNKNOWN_PROVIDER_ACCOUNT_USERNAME : GIT_PROVIDER_DESCRIPTORS[provider].accountUsername;
}

interface RotateCredentialFormProperties {
  projectId: string;
  provider: GitProvider | null;
  serverUrl: string | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

/**
 * The rotate-credential dialog's interactive body: submits a new token and, on success, shows the
 * server-returned hint rather than the token itself — the panel never displays a raw token, only
 * what `PUT …/git/credential` hands back. The server checks the token against the repository before
 * saving it; a refused token leaves the dialog open with the token still in the field and the reason
 * above it, so it can be corrected and resubmitted.
 */
function RotateCredentialForm({ projectId, provider, serverUrl, open, onOpenChange }: RotateCredentialFormProperties) {
  const [token, setToken] = useState('');
  const accountUsernameField = accountUsernameFieldFor(provider);
  const [accountUsername, setAccountUsername] = useState('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [tokenHint, setTokenHint] = useState<string | null | undefined>(undefined);

  const onScreen = useRef(true);
  useEffect(() => {
    onScreen.current = true;
    return () => {
      onScreen.current = false;
    };
  }, []);

  // A fresh open starts clean: a previous rotation's hint/error never lingers into this one.
  useEffect(() => {
    if (open) {
      setError(null);
      setTokenHint(undefined);
      setToken('');
      setAccountUsername('');
    }
  }, [open]);

  const canSubmit = token.length > 0 && !pending;

  const handleSubmit = async (event: React.SyntheticEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!canSubmit) return;
    setPending(true);
    setError(null);
    try {
      const input: RotateGitCredentialInput = { token };
      // A hidden field is never sent, even if it held a value before the provider became known.
      const trimmedAccountUsername = accountUsernameField === null ? '' : accountUsername.trim();
      if (trimmedAccountUsername.length > 0) input.accountUsername = trimmedAccountUsername;
      const result = await rotateGitCredential(projectId, input);
      if (!onScreen.current) return;
      // Verified and stored: the token has done its job, so it leaves component state now. A refusal
      // (below) keeps it in the field instead, ready to be corrected.
      setToken('');
      setTokenHint(result.tokenHint);
    } catch (caughtError) {
      if (!onScreen.current) return;
      setError(describeRotateFailure(caughtError));
    } finally {
      if (onScreen.current) setPending(false);
    }
  };

  return (
    <>
      <Dialog.Title className="flex items-center gap-2 text-lg font-semibold">
        <KeyRound className="h-5 w-5 text-primary" aria-hidden="true" />
        Rotate access credential
      </Dialog.Title>
      <Dialog.Description className="mt-2 text-sm text-muted-foreground">
        Replaces the access token stored for this repository&apos;s connection. The new token is checked against the
        repository first; the current one stays in place unless it works.
      </Dialog.Description>

      <form onSubmit={handleSubmit} className="mt-4 space-y-4">
        {error && (
          <div role="alert" className="rounded-md bg-destructive/10 p-2 text-sm text-destructive">
            {error}
          </div>
        )}

        {tokenHint !== undefined && (
          <p className="text-sm text-muted-foreground">
            Credential updated — new token ends in {tokenHint ?? 'an unknown value'}.
          </p>
        )}

        {serverUrl !== null && (
          <div className="space-y-2">
            <Label htmlFor={ROTATE_SERVER_URL_FIELD_ID}>Data Center server URL</Label>
            <Input
              id={ROTATE_SERVER_URL_FIELD_ID}
              value={serverUrl}
              readOnly
              aria-describedby={ROTATE_SERVER_URL_HINT_ID}
            />
            <p id={ROTATE_SERVER_URL_HINT_ID} className="text-xs text-muted-foreground">
              The new token is checked against this server. To use a different server, disconnect and connect again.
            </p>
          </div>
        )}

        <div className="space-y-2">
          <Label htmlFor={ROTATE_TOKEN_FIELD_ID}>New access token</Label>
          <Input
            id={ROTATE_TOKEN_FIELD_ID}
            type="password"
            value={token}
            onChange={(event) => {
              setToken(event.target.value);
              setTokenHint(undefined);
            }}
            placeholder="Personal access token"
            autoComplete="off"
            disabled={pending}
          />
        </div>

        {accountUsernameField !== null && (
          <div className="space-y-2">
            <Label htmlFor={ROTATE_ACCOUNT_USERNAME_FIELD_ID}>{accountUsernameField.label}</Label>
            <Input
              id={ROTATE_ACCOUNT_USERNAME_FIELD_ID}
              value={accountUsername}
              onChange={(event) => setAccountUsername(event.target.value)}
              aria-describedby={ROTATE_ACCOUNT_USERNAME_HINT_ID}
              autoComplete="off"
              spellCheck={false}
              disabled={pending}
            />
            <p id={ROTATE_ACCOUNT_USERNAME_HINT_ID} className="text-xs text-muted-foreground">
              {accountUsernameField.hint}
            </p>
          </div>
        )}

        <div className="flex justify-end gap-3 pt-2">
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
            Close
          </Button>
          <Button type="submit" disabled={!canSubmit}>
            {pending ? 'Checking token…' : 'Rotate credential'}
          </Button>
        </div>
      </form>
    </>
  );
}

interface RotateCredentialDialogProperties {
  projectId: string;
  /**
   * The connected repository's provider, which decides whether an account username is offered; null
   * when the status did not name one, in which case the optional field is shown for every provider.
   */
  provider: GitProvider | null;
  /**
   * The Bitbucket Data Center server the connection named, shown read-only: a rotation keeps it, so
   * the user sees which server the new token is checked against. Null for every other provider.
   */
  serverUrl: string | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

/**
 * Rotates the connected repository's stored access credential. Escape and outside clicks never
 * dismiss it, same as the other dialogs here, so a shown token hint is never lost to a stray click.
 */
export function RotateCredentialDialog({
  projectId,
  provider,
  serverUrl,
  open,
  onOpenChange,
}: RotateCredentialDialogProperties) {
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 bg-black/50 z-50" />
        <Dialog.Content
          className="fixed left-1/2 top-1/2 z-50 -translate-x-1/2 -translate-y-1/2 w-full max-w-md rounded-lg bg-background p-6 shadow-lg"
          onPointerDownOutside={(event) => event.preventDefault()}
          onEscapeKeyDown={(event) => event.preventDefault()}
        >
          <RotateCredentialForm
            projectId={projectId}
            provider={provider}
            serverUrl={serverUrl}
            open={open}
            onOpenChange={onOpenChange}
          />
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
