'use client';

/**
 * The project settings page's "Git Repository" section: connect an existing remote, initialize a
 * brand-new one, rotate the stored access credential, and disconnect — the four owner-gated actions
 * that drive `apps/api`'s `POST/PUT …/git/{connect,initialize,disconnect,credential}` routes. Each
 * action's form+dialog lives in its own module ({@link ConnectOrInitializeDialog},
 * {@link RotateCredentialDialog}, {@link DisconnectDialog}); this section only chooses which view
 * to show and opens the matching dialog.
 *
 * Connection state is derived ENTIRELY from {@link useGitStatus} — its `connected` boolean, itself
 * derived from a 404 on the status endpoint — since there is no fetchable "current repository"
 * endpoint to read provider/remoteUrl/tokenHint from after the fact. The connected view therefore
 * shows only a plain connected state plus whatever `useGitStatus` already carries (branch, sync
 * status); a credential rotation's `tokenHint` is shown only once, straight from that call's own
 * response, as a status line under the section once the rotate dialog has closed.
 */
import { useCallback, useState } from 'react';
import { GitBranch, KeyRound, Link2, Unplug } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useGitStatus } from '@/hooks/use-git-status';
import { ReattachRepositoryNotice } from '@/components/git/reattach-repository-notice';
import { ConnectOrInitializeDialog } from './repository-connect-dialog';
import { RotateCredentialDialog } from './repository-rotate-dialog';
import { DisconnectDialog } from './repository-disconnect-dialog';
import { GitLiveUpdatesIndicator } from './git-live-updates-indicator';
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
}

/**
 * The project settings page's "Git Repository" section. Reads {@link useGitStatus} and branches on
 * its `connected` boolean: disconnected offers Connect/Initialize, a connection whose working tree is
 * missing offers Re-attach, connected offers Rotate credential/Disconnect (plus whatever branch/sync info `useGitStatus` already carries). Every
 * action reloads that same status afterward so the section re-derives which view to show — no
 * separate poll of the status endpoint is added beyond the one initialize-operation poll.
 */
export function RepositorySection({ projectId }: RepositorySectionProperties) {
  const { status, connected, loading, needsReattach, refetch } = useGitStatus(projectId);
  const [openDialog, setOpenDialog] = useState<OpenDialog>(null);
  // The last rotation's confirmation: undefined until one succeeds, then the hint it returned (or null).
  const [rotatedHint, setRotatedHint] = useState<string | null | undefined>(undefined);
  // A rotation re-registers a webhook the old token could not: the live-update line is read again so
  // it says at once whether the new token may manage webhooks, instead of the old token's state.
  const [rotations, setRotations] = useState(0);
  const handleRotated = useCallback((tokenHint: string | null) => {
    setRotatedHint(tokenHint);
    setRotations((count) => count + 1);
  }, []);

  const closeDialog = () => setOpenDialog(null);

  if (loading) {
    return <p className="text-sm text-muted-foreground">Loading repository connection…</p>;
  }

  if (needsReattach) {
    // Connected, but the working tree is missing: connecting again would be refused as already
    // connected, so the repair is offered instead.
    return (
      <div className="space-y-4">
        <ReattachRepositoryNotice projectId={projectId} canReattach onReattached={() => void refetch()} />
      </div>
    );
  }

  if (!connected) {
    return (
      <div className="space-y-4">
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
          onSucceeded={() => void refetch()}
        />
        <ConnectOrInitializeDialog
          projectId={projectId}
          mode="initialize"
          open={openDialog === 'initialize'}
          onOpenChange={(open) => {
            if (!open) closeDialog();
          }}
          onSucceeded={() => void refetch()}
        />
      </div>
    );
  }

  return (
    <div className="space-y-4">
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

      <GitLiveUpdatesIndicator key={rotations} projectId={projectId} />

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
        open={openDialog === 'rotate'}
        onOpenChange={(open) => {
          if (!open) closeDialog();
        }}
        onRotated={handleRotated}
      />
      <DisconnectDialog
        projectId={projectId}
        open={openDialog === 'disconnect'}
        onOpenChange={(open) => {
          if (!open) closeDialog();
        }}
        onDisconnected={() => void refetch()}
      />
    </div>
  );
}
