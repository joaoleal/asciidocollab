'use client';

/**
 * The "Git Repository" settings section's rotate-credential dialog: replaces the access token
 * stored for a connected repository. Split out of `RepositorySection` so this form and its
 * dialog wrapper live on their own.
 */
import { useEffect, useRef, useState } from 'react';
import { KeyRound } from 'lucide-react';
import { AppDialog } from '@/components/ui/app-dialog';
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
import { TokenTypeField } from './provider-picker';
import { describeRotateFailure } from './repository-error-messages';

const ROTATE_TOKEN_FIELD_ID = 'repository-rotate-token';

/** Added to the rotate dialog's description while a provider webhook is registered. */
export const ROTATE_KEEPS_WEBHOOK =
  'The registered webhook keeps working; the new token must also be allowed to manage webhooks, so the webhook can be removed when you disconnect.';

/** The token placeholder while the connected provider is not known yet. */
const UNKNOWN_PROVIDER_TOKEN_PLACEHOLDER = 'Access token';

interface RotateCredentialFormProperties {
  projectId: string;
  provider: GitProvider | null;
  webhookRegistered: boolean;
  onOpenChange: (open: boolean) => void;
  onRotated: (tokenHint: string | null) => void;
}

/**
 * The rotate-credential dialog's interactive body. The server checks the token against the
 * repository before saving it. A verified token closes the dialog and hands the server-returned hint
 * (never the token) to the page, which confirms the change without blocking; a refused token leaves
 * the dialog open with everything still typed and the reason in its error region, so it can be
 * corrected and resubmitted. The form remounts on every open (the dialog unmounts it on close), so
 * nothing typed lingers into the next one.
 */
function RotateCredentialForm({ projectId, provider, webhookRegistered, onOpenChange, onRotated }: RotateCredentialFormProperties) {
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
  /** Takes an edit, and drops the refusal of what was typed before it. */
  const edit = (apply: (value: string) => void) => (value: string) => {
    setError(null);
    apply(value);
  };
  const editToken = edit(setToken);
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
    <AppDialog
      open
      onOpenChange={onOpenChange}
      icon={KeyRound}
      title="Rotate access credential"
      description={`Replaces the access token stored for this repository's connection. The new token is checked against the repository first; the current one stays in place unless it works.${webhookRegistered ? ` ${ROTATE_KEEPS_WEBHOOK}` : ''}`}
      error={error}
      onSubmit={handleSubmit}
      footer={
        <>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabledReason={pending && 'Checking the token…'}>
            Cancel
          </Button>
          <Button type="submit" busy={pending} disabledReason={token.length === 0 && 'Enter the new access token first'}>
            {pending ? 'Checking token…' : 'Rotate credential'}
          </Button>
        </>
      }
    >
      <div className="space-y-2">
        <Label htmlFor={ROTATE_TOKEN_FIELD_ID}>New access token</Label>
        <Input
          id={ROTATE_TOKEN_FIELD_ID}
          type="password"
          value={token}
          onChange={(event) => editToken(event.target.value)}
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
          onTokenKindChange={edit(setTokenKind)}
          accountUsername={accountUsername}
          onAccountUsernameChange={edit(setAccountUsername)}
          disabled={pending}
        />
      )}
    </AppDialog>
  );
}

interface RotateCredentialDialogProperties {
  projectId: string;
  /**
   * The connected repository's provider, which decides the token wording and whether a token type is
   * asked; null while the status has not named one.
   */
  provider: GitProvider | null;
  /** Whether a provider webhook is registered, which the new token must be able to manage; false when unknown. */
  webhookRegistered?: boolean;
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
export function RotateCredentialDialog({
  projectId,
  provider,
  webhookRegistered = false,
  open,
  onOpenChange,
  onRotated,
}: RotateCredentialDialogProperties) {
  if (!open) return null;
  return (
    <RotateCredentialForm
      projectId={projectId}
      provider={provider}
      webhookRegistered={webhookRegistered}
      onOpenChange={onOpenChange}
      onRotated={onRotated}
    />
  );
}
