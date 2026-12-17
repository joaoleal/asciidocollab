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
import {
  GIT_PROVIDER_DESCRIPTORS,
  accountUsernameMissing,
  defaultTokenKind,
  normalizedAccountUsername,
} from '@/lib/git/git-provider-descriptors';
import type { GitProvider } from '@asciidocollab/shared';
import { GitDialogError } from './git-dialog-error';
import { TokenTypeField } from './provider-picker';
import { describeRotateFailure } from './repository-error-messages';

const ROTATE_TOKEN_FIELD_ID = 'repository-rotate-token';

/** The token placeholder while the connected provider is not known yet. */
const UNKNOWN_PROVIDER_TOKEN_PLACEHOLDER = 'Access token';

interface RotateCredentialFormProperties {
  projectId: string;
  provider: GitProvider | null;
  onOpenChange: (open: boolean) => void;
  onRotated: (tokenHint: string | null) => void;
}

/**
 * The rotate-credential dialog's interactive body. The server checks the token against the
 * repository before saving it. A verified token closes the dialog and hands the server-returned hint
 * (never the token) to the page, which confirms the change without blocking; a refused token leaves
 * the dialog open with everything still typed and the reason in its error region, so it can be
 * corrected and resubmitted. The form remounts on every open (Radix unmounts the portal on close), so
 * nothing typed lingers into the next one.
 */
function RotateCredentialForm({ projectId, provider, onOpenChange, onRotated }: RotateCredentialFormProperties) {
  const [token, setToken] = useState('');
  const [tokenKind, setTokenKind] = useState(() => (provider === null ? '' : defaultTokenKind(provider)));
  const [accountUsername, setAccountUsername] = useState('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const onScreen = useRef(true);
  useEffect(() => {
    onScreen.current = true;
    return () => {
      onScreen.current = false;
    };
  }, []);

  const tokenPlaceholder = provider === null ? UNKNOWN_PROVIDER_TOKEN_PLACEHOLDER : GIT_PROVIDER_DESCRIPTORS[provider].tokenPlaceholder;
  const canSubmit = token.length > 0 && !pending;

  const handleSubmit = async (event: React.SyntheticEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!canSubmit) return;
    if (provider !== null && accountUsernameMissing(provider, tokenKind, accountUsername)) return;
    setPending(true);
    setError(null);
    try {
      const input: RotateGitCredentialInput = { token };
      const sentAccountUsername = provider === null ? undefined : normalizedAccountUsername(provider, tokenKind, accountUsername);
      if (sentAccountUsername !== undefined) input.accountUsername = sentAccountUsername;
      const result = await rotateGitCredential(projectId, input);
      if (!onScreen.current) return;
      onRotated(result.tokenHint);
      onOpenChange(false);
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
        <div className="space-y-2">
          <Label htmlFor={ROTATE_TOKEN_FIELD_ID}>New access token</Label>
          <Input
            id={ROTATE_TOKEN_FIELD_ID}
            type="password"
            value={token}
            onChange={(event) => setToken(event.target.value)}
            placeholder={tokenPlaceholder}
            autoComplete="off"
            disabled={pending}
          />
        </div>

        {provider !== null && (
          <TokenTypeField
            idBase="repository-rotate"
            provider={provider}
            tokenKind={tokenKind}
            onTokenKindChange={setTokenKind}
            accountUsername={accountUsername}
            onAccountUsernameChange={setAccountUsername}
            disabled={pending}
          />
        )}

        <GitDialogError message={error} />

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
   * The connected repository's provider, which decides the token wording and whether a token type is
   * asked; null while the status has not named one.
   */
  provider: GitProvider | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /**
   * Called once a new token was verified and stored, just before the dialog closes.
   *
   * @param tokenHint - The display-safe hint the server derived from the new token, or null.
   */
  onRotated: (tokenHint: string | null) => void;
}

/**
 * Rotates the connected repository's stored access credential. Escape and outside clicks never
 * dismiss it, same as the other dialogs here, so a half-typed token is never lost to a stray click.
 */
export function RotateCredentialDialog({ projectId, provider, open, onOpenChange, onRotated }: RotateCredentialDialogProperties) {
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 bg-black/50 z-50" />
        <Dialog.Content
          className="fixed left-1/2 top-1/2 z-50 -translate-x-1/2 -translate-y-1/2 w-full max-w-md rounded-lg bg-background p-6 shadow-lg"
          onPointerDownOutside={(event) => event.preventDefault()}
          onEscapeKeyDown={(event) => event.preventDefault()}
        >
          <RotateCredentialForm projectId={projectId} provider={provider} onOpenChange={onOpenChange} onRotated={onRotated} />
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
