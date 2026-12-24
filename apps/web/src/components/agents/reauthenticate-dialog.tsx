'use client';

import { useEffect, useId, useRef, useState } from 'react';
import { KeyRound } from 'lucide-react';
import { AppDialog } from '@/components/ui/app-dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { pendingActionsApi } from '@/lib/api/pending-actions';
import { ApiError } from '@/lib/api/transport';
import { agentFailureMessage } from './agent-failure-message';

/** Properties for {@link ReauthenticateDialog}. */
export interface ReauthenticateDialogProperties {
  /** Whether it shows. */
  open: boolean;
  /**
   * Opens or closes it.
   *
   * @param open - Whether it should show.
   */
  onOpenChange: (open: boolean) => void;
  /** Why the password is needed, as a sentence. */
  reason: string;
  /** Called once the password was accepted, before the dialog closes. */
  onReauthenticated: () => void;
}

/**
 * Tells whether the server refused a step because the person has to enter their password again first.
 *
 * @param error - What the request threw.
 * @returns True when the step can be tried again after {@link ReauthenticateDialog}.
 */
export function needsPassword(error: unknown): boolean {
  return error instanceof ApiError && error.status === 401 && error.code === 'reauth_required';
}

/**
 * Asks the signed-in person for their password again before a step that needs it, such as a push or giving
 * an agent more access. A wrong password counts toward the sign-in lockout, so the dialog says what the
 * server answered and never retries on its own. Only its buttons close it, so a typed password survives a
 * stray click.
 *
 * @param props - Whether it shows, and what to do once the password was accepted.
 * @returns The dialog, or nothing while closed.
 */
export function ReauthenticateDialog({ open, onOpenChange, reason, onReauthenticated }: ReauthenticateDialogProperties) {
  if (!open) return null;
  return <ReauthenticateForm onOpenChange={onOpenChange} reason={reason} onReauthenticated={onReauthenticated} />;
}

/** The open dialog; it mounts fresh on every opening, so no password outlives it. */
function ReauthenticateForm({ onOpenChange, reason, onReauthenticated }: Omit<ReauthenticateDialogProperties, 'open'>) {
  const fieldId = useId();
  const [password, setPassword] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const onScreen = useRef(true);
  useEffect(() => {
    onScreen.current = true;
    return () => {
      onScreen.current = false;
    };
  }, []);

  const submit = async (event: React.SyntheticEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (password === '' || sending) return;
    setSending(true);
    setError(null);
    try {
      await pendingActionsApi.reauthenticate(password);
    } catch (error_) {
      if (!onScreen.current) return;
      setError(agentFailureMessage(error_, 'confirm your password'));
      setSending(false);
      return;
    }
    onReauthenticated();
    onOpenChange(false);
  };

  return (
    <AppDialog
      open
      onOpenChange={onOpenChange}
      icon={KeyRound}
      title="Enter your password again"
      description={reason}
      error={error}
      onSubmit={(event) => void submit(event)}
      data-testid="reauthenticate-dialog"
      footer={
        <>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabledReason={sending && 'Checking the password…'}>
            Cancel
          </Button>
          <Button type="submit" busy={sending} disabledReason={password === '' && 'Enter your password first'}>
            Confirm password
          </Button>
        </>
      }
    >
      <div className="space-y-2">
        <Label htmlFor={fieldId}>Password</Label>
        <Input
          id={fieldId}
          type="password"
          value={password}
          onChange={(event) => setPassword(event.target.value)}
          autoComplete="current-password"
          disabled={sending}
          autoFocus
        />
      </div>
    </AppDialog>
  );
}
