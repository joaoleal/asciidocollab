'use client';

/**
 * The project settings page's "Git Repository" section: connect an existing remote, initialize a
 * brand-new one, rotate the stored access credential, and disconnect — the four owner-gated actions
 * that drive `apps/api`'s `POST/PUT …/git/{connect,initialize,disconnect,credential}` routes. Each
 * action's form+dialog lives in its own module ({@link ConnectOrInitializeDialog},
 * {@link RotateCredentialDialog}, {@link DisconnectDialog}); this section only chooses which view
 * to show and opens the matching dialog.
 *
 * Whether the project is connected, and to which provider and remote URL, is read from
 * {@link useGitConnection}; the branch and sync status come from {@link useGitStatus}, which reads
 * only once the project is known to be connected. A credential rotation's `tokenHint` is shown only
 * once, straight from that call's own response, as a status line under the section once the rotate
 * dialog has closed.
 */
import { useCallback, useState } from 'react';
import { GitBranch, KeyRound, Link2, Unplug } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useGitStatus } from '@/hooks/use-git-status';
import { useGitConnection } from '@/hooks/use-git-connection';
import { useFileTreeEvents } from '@/hooks/use-file-tree-events';
import { GIT_PROVIDER_DESCRIPTORS } from '@/lib/git/git-provider-descriptors';
import { ReattachRepositoryNotice } from '@/components/git/reattach-repository-notice';
import { ConnectOrInitializeDialog } from './repository-connect-dialog';
import { RotateCredentialDialog } from './repository-rotate-dialog';
import { DisconnectDialog } from './repository-disconnect-dialog';
import { GitLiveUpdatesIndicator } from './git-live-updates-indicator';
import { describeOAuthReturn } from './repository-error-messages';
import type { GitSyncStatus } from '@asciidocollab/shared';

/**
 * Words for a repository's stored sync status on the settings page, which has no live ahead/behind
 * counts to show — so each value is phrased as a sentence fragment rather than the toolbar's terse
 * label, and never as the raw enum. The switch is exhaustive with no `default` arm, so adding a
 * {@link GitSyncStatus} value is a compile error here until it is worded.
 *
 * @param status - The repository's stored sync status.
 * @returns The human wording shown next to the branch.
 */
export function describeRepositorySyncStatus(status: GitSyncStatus): string {
  switch (status) {
    case 'UP_TO_DATE': {
      return 'Up to date with the remote';
    }
    case 'AHEAD': {
      return 'Has commits to push';
    }
    case 'BEHIND': {
      return 'Has commits to pull';
    }
    case 'DIVERGED': {
      return 'Diverged from the remote';
    }
    case 'CONFLICTED': {
      return 'Has conflicts to resolve';
    }
    case 'DISCONNECTED': {
      return 'Remote unreachable';
    }
    case 'NEEDS_REAUTH': {
      return 'Reconnect needed — rotate the credential';
    }
  }
}

/** Which dialog, if any, is currently open on the section. */
type OpenDialog = 'connect' | 'initialize' | 'rotate' | 'disconnect' | null;

/** Props for {@link RepositorySection}. */
export interface RepositorySectionProperties {
  /** The project whose git repository connection this section manages. */
  projectId: string;
  /**
   * How a guided (OAuth) connect ended, as the server's redirect back to this page reported it in
   * `?gitOAuth=`: `connected`, `pending` (the server was still connecting) or `failed`.
   */
  oauthReturn?: string | null;
}

/**
 * The project settings page's "Git Repository" section. Reads {@link useGitConnection} and
 * {@link useGitStatus} and branches on whether the project is connected: disconnected offers Connect/Initialize, a connection whose working tree is
 * missing offers Re-attach, connected names the provider and remote URL and offers Rotate
 * credential/Disconnect. Every action reloads the connection and the status afterward so the section re-derives which view to show — no
 * separate poll of the status endpoint is added beyond the one initialize-operation poll.
 */
export function RepositorySection({ projectId, oauthReturn = null }: RepositorySectionProperties) {
  const gitConnection = useGitConnection(projectId);
  const { status, connected, loading, needsReattach, refetch: refetchStatus } = useGitStatus(
    projectId,
    gitConnection.readRepository,
  );
  const { connection, refetch: refetchConnection } = gitConnection;
  const [openDialog, setOpenDialog] = useState<OpenDialog>(null);
  // The last rotation's confirmation: undefined until one succeeds, then the hint it returned (or null).
  // It describes the connection it was made on, so it goes whenever the connection is read again.
  const [rotatedHint, setRotatedHint] = useState<string | null | undefined>(undefined);
  // The connection is read first and the status only if that read still finds a repository: read
  // together, the status request would go out while `readRepository` still held the value from
  // before a disconnect, and the API answers a project without a repository with a 404.
  // Whether the live-update line last found a registered webhook, which the rotate and disconnect
  // dialogs then mention. Like the hint, it belongs to the connection it was read for.
  const [webhookRegistered, setWebhookRegistered] = useState(false);
  const refetch = useCallback(async () => {
    setRotatedHint(undefined);
    setWebhookRegistered(false);
    const state = await refetchConnection();
    if (state === 'connected' || state === 'failed') await refetchStatus();
  }, [refetchConnection, refetchStatus]);
  const reloadAfterChange = useCallback(() => {
    void refetch();
  }, [refetch]);
  // A change made elsewhere, or a connect the server finished after it had to stop waiting for it, is
  // announced on the project's event stream: the section re-reads which view to show.
  useFileTreeEvents(projectId, { onGitStateChanged: reloadAfterChange });
  // A rotation re-registers a webhook the old token could not: the live-update line is read again so
  // it says at once whether the new token may manage webhooks, instead of the old token's state.
  const [rotations, setRotations] = useState(0);
  const handleRotated = useCallback((tokenHint: string | null) => {
    setRotatedHint(tokenHint);
    setRotations((count) => count + 1);
  }, []);

  const closeDialog = () => setOpenDialog(null);
  const oauthMessage = describeOAuthReturn(oauthReturn, connected);
  const oauthStatus = oauthMessage === null ? null : (
    <p role="status" className="text-sm text-muted-foreground">
      {oauthMessage}
    </p>
  );

  if (gitConnection.state === 'loading' || loading) {
    return <p className="text-sm text-muted-foreground">Loading repository connection…</p>;
  }

  if (needsReattach) {
    // Connected, but the working tree is missing: connecting again would be refused as already
    // connected, so the repair is offered instead.
    return (
      <div className="space-y-4">
        <ReattachRepositoryNotice projectId={projectId} canReattach onReattached={reloadAfterChange} />
      </div>
    );
  }

  if (!connected) {
    return (
      <div className="space-y-4">
        {oauthStatus}
        <p className="text-sm text-muted-foreground">
          This project is not connected to a remote git repository.
        </p>
        <div className="flex gap-3">
          <Button variant="outline" icon={<Link2 />} opens="dialog" onClick={() => setOpenDialog('connect')}>
            Connect to a remote
          </Button>
          <Button variant="outline" icon={<GitBranch />} opens="dialog" onClick={() => setOpenDialog('initialize')}>
            Initialize & publish
          </Button>
        </div>

        <ConnectOrInitializeDialog
          projectId={projectId}
          mode="connect"
          open={openDialog === 'connect'}
          onOpenChange={(open) => {
            if (!open) closeDialog();
          }}
          onSucceeded={reloadAfterChange}
        />
        <ConnectOrInitializeDialog
          projectId={projectId}
          mode="initialize"
          open={openDialog === 'initialize'}
          onOpenChange={(open) => {
            if (!open) closeDialog();
          }}
          onSucceeded={reloadAfterChange}
        />
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {oauthStatus}
      <div className="flex items-center gap-2 text-sm">
        <span className="flex items-center gap-1 text-[hsl(var(--success))]">
          <GitBranch className="h-4 w-4" aria-hidden="true" />
          Connected
        </span>
        {status && (
          <>
            <span className="text-muted-foreground">·</span>
            <span className="text-muted-foreground">{status.branch}</span>
            <span className="text-muted-foreground">·</span>
            <span className="text-muted-foreground">{describeRepositorySyncStatus(status.syncStatus)}</span>
          </>
        )}
      </div>

      {connection && (
        <dl className="grid grid-cols-[max-content_1fr] gap-x-3 gap-y-1 text-sm">
          <dt className="text-muted-foreground">Provider</dt>
          <dd>{GIT_PROVIDER_DESCRIPTORS[connection.provider].label}</dd>
          <dt className="text-muted-foreground">Remote URL</dt>
          <dd className="break-all font-mono text-xs leading-5">{connection.remoteUrl}</dd>
        </dl>
      )}

      <GitLiveUpdatesIndicator key={rotations} projectId={projectId} onWebhookRegisteredChange={setWebhookRegistered} />

      <div className="flex gap-3">
        <Button
          variant="outline"
          icon={<KeyRound />}
          opens="dialog"
          onClick={() => {
            setRotatedHint(undefined);
            setOpenDialog('rotate');
          }}
        >
          Rotate credential
        </Button>
        <Button variant="destructive" icon={<Unplug />} opens="dialog" onClick={() => setOpenDialog('disconnect')}>
          Disconnect
        </Button>
      </div>

      {rotatedHint !== undefined && (
        <p role="status" className="text-sm text-muted-foreground">
          Credential updated — the new token ends in {rotatedHint ?? 'an unknown value'}.
        </p>
      )}

      <RotateCredentialDialog
        projectId={projectId}
        provider={status?.provider ?? null}
        webhookRegistered={webhookRegistered}
        open={openDialog === 'rotate'}
        onOpenChange={(open) => {
          if (!open) closeDialog();
        }}
        onRotated={handleRotated}
      />
      <DisconnectDialog
        projectId={projectId}
        webhookRegistered={webhookRegistered}
        open={openDialog === 'disconnect'}
        onOpenChange={(open) => {
          if (!open) closeDialog();
        }}
        onDisconnected={reloadAfterChange}
      />
    </div>
  );
}
