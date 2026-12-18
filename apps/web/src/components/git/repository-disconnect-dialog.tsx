'use client';

/**
 * The "Git Repository" settings section's disconnect dialog: confirms before unlinking the
 * project's connected repository. Split out of `RepositorySection` so this destructive confirm
 * form and its dialog wrapper live on their own.
 */
import { useEffect, useRef, useState } from 'react';
import { Unplug } from 'lucide-react';
import { AppDialog } from '@/components/ui/app-dialog';
import { Button } from '@/components/ui/button';
import { disconnectRepository } from '@/lib/api/git';
import { describeDisconnectFailure } from './repository-error-messages';

/** Added to the disconnect dialog's description while a provider webhook is registered. */
export const DISCONNECT_REMOVES_WEBHOOK = 'The webhook registered for instant updates is removed from the repository.';

interface DisconnectConfirmFormProperties {
  projectId: string;
  webhookRegistered: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onDisconnected: () => void;
}

/** The disconnect dialog's interactive body: confirms, then calls the disconnect endpoint. */
function DisconnectConfirmForm({ projectId, webhookRegistered, open, onOpenChange, onDisconnected }: DisconnectConfirmFormProperties) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const onScreen = useRef(true);
  useEffect(() => {
    onScreen.current = true;
    return () => {
      onScreen.current = false;
    };
  }, []);

  useEffect(() => {
    if (open) setError(null);
  }, [open]);

  const handleConfirm = async () => {
    setPending(true);
    setError(null);
    try {
      await disconnectRepository(projectId);
      if (!onScreen.current) return;
      onDisconnected();
      onOpenChange(false);
    } catch (caughtError) {
      if (!onScreen.current) return;
      setError(describeDisconnectFailure(caughtError));
    } finally {
      if (onScreen.current) setPending(false);
    }
  };

  return (
    <AppDialog
      open={open}
      onOpenChange={onOpenChange}
      icon={Unplug}
      tone="destructive"
      risk="The stored access credential is deleted, and commits you have not pushed are no longer tracked against the remote."
      title="Disconnect this repository?"
      description={`Unlinks the remote from this project. Your files stay exactly as they are, and you can connect or initialize again afterwards.${webhookRegistered ? ` ${DISCONNECT_REMOVES_WEBHOOK}` : ''}`}
      error={error}
      footer={
        <>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabledReason={pending && 'Disconnecting…'}>
            Cancel
          </Button>
          <Button variant="destructive" onClick={() => void handleConfirm()} busy={pending}>
            {pending ? 'Disconnecting…' : 'Disconnect'}
          </Button>
        </>
      }
    />
  );
}

interface DisconnectDialogProperties {
  projectId: string;
  /** Whether a provider webhook is registered, which disconnecting removes; false when unknown. */
  webhookRegistered?: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onDisconnected: () => void;
}

/**
 * Confirms before unlinking the project's connected repository. Escape and outside clicks never
 * dismiss it, so a stray click can't fire an irreversible action; only Cancel or the explicit
 * Disconnect button closes it.
 */
export function DisconnectDialog({
  projectId,
  webhookRegistered = false,
  open,
  onOpenChange,
  onDisconnected,
}: DisconnectDialogProperties) {
  if (!open) return null;
  return (
    <DisconnectConfirmForm
      projectId={projectId}
      webhookRegistered={webhookRegistered}
      open={open}
      onOpenChange={onOpenChange}
      onDisconnected={onDisconnected}
    />
  );
}
