'use client';
import { Check, GitBranch, Undo2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Tooltip } from '@/components/ui/tooltip';
import { GitConnectionStatusBar } from '@/components/git/git-connection-status-bar';
import { GitActivityIndicator } from '@/components/git/git-activity-indicator';
import { BranchSwitcher } from '@/components/git/branch-switcher';
import { ReattachRepositoryNotice } from '@/components/git/reattach-repository-notice';
import type { UndoableGitAction, useProjectGit } from './use-project-git';

interface GitToolbarProperties {
  git: ReturnType<typeof useProjectGit>;
  /** The editor capability that gates committing/pulling/pushing/branch-switching and discarding. */
  canEdit: boolean;
}

/**
 * The header's git cluster: activity, branch switcher, sync readout with its one primary action and
 * the "Git actions" menu (see `GitConnectionStatusBar`), and the transient "Undo" after a clean pull
 * or branch switch — or, for a connected project whose working tree is missing, only the
 * "needs to be re-attached" notice with its repair. Everything secondary lives in the menu, so the cluster's width barely changes as
 * the repository's state does and the header never overflows at laptop widths.
 */
export function GitToolbar({ git, canEdit }: GitToolbarProperties) {
  const conflicted = git.gitStatus?.syncStatus === 'CONFLICTED';
  if (git.gitNeedsReattach) {
    // Connected, but with no working tree to read: nothing else in the cluster can work until the
    // repair runs, so it stands alone.
    return (
      <div role="group" aria-label="Git" className="flex min-w-0 items-center gap-2">
        <ReattachRepositoryNotice projectId={git.projectId} canReattach={canEdit} onReattached={git.handleReattached} />
      </div>
    );
  }
  return (
    <div className="flex min-w-0 items-center gap-2">
      <div
        role="group"
        aria-label="Git"
        className="flex min-w-0 items-center gap-1.5"
      >
        <GitActivityIndicator activeOperation={git.activeGitOperation} finishedOperation={git.finishedGitOperation} />
        {git.canSwitchBranches ? (
          <BranchSwitcher
            current={git.branches.current}
            branches={git.branches.branches}
            loading={git.branches.loading}
            switchPending={git.branches.switchPending}
            onSwitch={git.branches.switchBranch}
            onCreate={git.branches.createBranch}
          />
        ) : (
          // A read-only viewer (no BranchSwitcher, since it can't switch) still needs to see which
          // branch a connected repo is on — otherwise a connected repo shows no branch name at all.
          git.gitConnected && (
            <Tooltip content={git.branches.current}>
              <span className="flex h-8 min-w-0 shrink items-center gap-1.5 whitespace-nowrap text-sm text-muted-foreground">
                <GitBranch className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span className="max-w-[8rem] truncate">
                  {git.branches.current ?? (git.branches.loading ? 'Loading…' : 'Branch')}
                </span>
              </span>
            </Tooltip>
          )
        )}
        <GitConnectionStatusBar
          status={git.gitStatus}
          connected={git.gitConnected}
          canCommit={canEdit}
          onCommitClick={() => git.setCommitDialogOpen(true)}
          behindAhead={git.behindAhead}
          canPull={git.canPull}
          onPullClick={git.pull.openPreview}
          pullPending={git.pull.pending}
          onPreviewPushClick={() => git.setPushPreviewOpen(true)}
          canPush={git.canPush}
          onPushClick={git.push.start}
          pushPending={git.push.pending}
          onCheckForUpdates={git.remoteRefresh.start}
          checkingForUpdates={git.remoteRefresh.pending}
          refreshing={git.gitRefreshing}
          onHistoryClick={() => git.setHistoryPanelOpen(true)}
          onDiscardClick={
            canEdit && git.canDiscard ? () => git.setDiscardDialogOpen(true) : undefined
          }
          onResolveConflictsClick={conflicted ? () => git.setConflictPanelOpen(true) : undefined}
        />
      </div>
      {canEdit && git.undoable && (
        <span className="flex min-w-0 items-center gap-1.5 whitespace-nowrap text-sm">
          <UndoableNote undoable={git.undoable} />
          <Button
            size="toolbar"
            variant="outline"
            icon={<Undo2 />}
            busy={git.undoPending}
            onClick={git.undoLast}
            aria-label={`Undo the last ${git.undoable.kind === 'pull' ? 'pull' : 'branch switch'}`}
            tooltip={`Undo the last ${git.undoable.kind === 'pull' ? 'pull' : 'branch switch'}: puts everything back as it was before`}
          >
            Undo
          </Button>
        </span>
      )}
    </div>
  );
}

/**
 * The transient note beside Undo. After a branch switch it reads "Now on <branch>": the verb is cut
 * to two words so that the branch, the one thing the note is there to say, keeps the width the
 * compact header has for it; a name too long even for that ends in "…" and the tooltip has it whole.
 *
 * @param props - What the note describes.
 * @param props.undoable - The pull or switch that Undo would take back.
 * @returns A status element holding a check mark and the text.
 */
export function UndoableNote({ undoable }: { undoable: UndoableGitAction }) {
  return (
    <Tooltip content={undoable.label}>
      <span
        role="status"
        aria-live="polite"
        className="flex min-w-0 items-center gap-1.5 text-[hsl(var(--success))]"
      >
        <Check className="h-4 w-4 shrink-0" aria-hidden="true" />
        {undoable.branch === undefined ? (
          <span className="max-w-[10rem] truncate">{undoable.label}</span>
        ) : (
          <>
            <span className="shrink-0">Now on</span>
            <span className="max-w-[12rem] truncate font-medium" data-testid="undoable-branch">
              {undoable.branch}
            </span>
          </>
        )}
      </span>
    </Tooltip>
  );
}
