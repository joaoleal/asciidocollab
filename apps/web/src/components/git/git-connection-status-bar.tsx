'use client';

import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  Check,
  Eye,
  GitCommitHorizontal,
  GitMerge,
  GitPullRequestArrow,
  History,
  KeyRound,
  Loader2,
  RefreshCw,
  Trash2,
  Unplug,
  Upload,
  type LucideIcon,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Tooltip } from '@/components/ui/tooltip';
import { GitActionsMenu, type GitMenuAction } from '@/components/git/git-actions-menu';
import { formatRelativeTime } from '@/lib/format-relative-time';
import type { BehindAheadDto, GitStatusDto, GitSyncStatus } from '@asciidocollab/shared';

/** A sync status's rendered style: the tokenized text className plus its accessible label. */
export interface SyncStatusStyle {
  /** Tailwind classes for the label's text color, built from design tokens only (no hardcoded colors). */
  className: string;
  /** Human-readable label — both the accessible name and the visible text. */
  label: string;
}

/**
 * Maps a repository's sync status to its rendered style. Pure and exported for unit testing.
 * Colors come from design tokens (CSS vars / the `destructive` theme color) so the readout reads
 * correctly in both light and dark themes. The switch is exhaustive with no `default` arm, so
 * adding a new {@link GitSyncStatus} value is a compile error here until it's mapped.
 */
export function syncStatusStyle(status: GitSyncStatus): SyncStatusStyle {
  switch (status) {
    case 'UP_TO_DATE': {
      return { className: 'text-[hsl(var(--success))]', label: 'Up to date' };
    }
    case 'AHEAD': {
      return { className: 'text-[hsl(var(--info))]', label: 'Ahead' };
    }
    case 'BEHIND': {
      return { className: 'text-[hsl(var(--warning))]', label: 'Behind' };
    }
    case 'DIVERGED': {
      return { className: 'text-[hsl(var(--warning))]', label: 'Diverged' };
    }
    case 'CONFLICTED': {
      return { className: 'text-destructive', label: 'Conflicted' };
    }
    case 'DISCONNECTED': {
      return { className: 'text-muted-foreground', label: 'Disconnected' };
    }
    case 'NEEDS_REAUTH': {
      // The stored credential was rejected — an attention state that steers the owner to rotate it.
      return { className: 'text-[hsl(var(--warning))]', label: 'Reconnect needed' };
    }
  }
}

/** The sync-status icon, keyed on the same value as {@link syncStatusStyle} — kept JSX-free there. */
const SYNC_STATUS_ICON: Readonly<Record<GitSyncStatus, LucideIcon>> = {
  UP_TO_DATE: Check,
  AHEAD: ArrowUp,
  BEHIND: ArrowDown,
  DIVERGED: GitMerge,
  CONFLICTED: AlertTriangle,
  DISCONNECTED: Unplug,
  NEEDS_REAUTH: KeyRound,
};

/**
 * Stored sync states that outrank the ahead/behind counts: each needs the user's attention for a
 * reason the counts cannot express, so its own label stays on screen (with the counts beside it).
 */
const ATTENTION_STATES: ReadonlySet<GitSyncStatus> = new Set(['CONFLICTED', 'DISCONNECTED', 'NEEDS_REAUTH']);

/** "1 commit" / "3 commits". */
function commits(count: number): string {
  return `${count} commit${count === 1 ? '' : 's'}`;
}

/** What the sync readout shows: which style to borrow, whether counts lead, and the full sentence. */
export interface SyncReadout {
  /**
   * The sync state whose {@link syncStatusStyle} colours the readout — derived from the counts when
   * they are known, so it can differ from the stored status.
   */
  styleStatus: GitSyncStatus;
  /**
   * `'push'`/`'pull'`: the readout is the count itself ("1 to push" / "2 to pull"). `'label'`: it is
   * the style's label ("Up to date", "Diverged", "Conflicted", …) with any non-zero counts beside it.
   * `'unpublished'`: the current branch does not exist on the remote yet — "Not published", with the
   * commits its first push would upload beside it.
   */
  form: 'push' | 'pull' | 'label' | 'unpublished';
  /** The state spelled out in full, for the tooltip. */
  sentence: string;
}

/**
 * Derives the sync readout from the stored status and the live ahead/behind counts. The stored status
 * is refreshed only by a remote fetch, so it routinely lags a fresh commit — printing it beside the
 * counts used to produce "Up to date ↑1". Whenever the counts are known they decide the wording; the
 * stored status speaks only for the attention states (conflicts, a lost remote, a rejected credential)
 * and while the counts have not loaded yet. Pure and exported for unit testing.
 *
 * @param syncStatus - The repository's stored sync status.
 * @param behindAhead - The live counts, or null while unknown.
 * @returns The style to use, the readout's form, and its full sentence.
 */
export function describeSyncReadout(syncStatus: GitSyncStatus, behindAhead: BehindAheadDto | null): SyncReadout {
  if (ATTENTION_STATES.has(syncStatus) || behindAhead === null) {
    return { styleStatus: syncStatus, form: 'label', sentence: syncStatusStyle(syncStatus).label };
  }
  const { ahead, behind } = behindAhead;
  // A missing flag means an older API: treat the branch as published, as before.
  if (behindAhead.published === false) {
    const sentence =
      ahead > 0
        ? `This branch is not on the remote yet: ${commits(ahead)} to publish`
        : 'This branch is not on the remote yet';
    return { styleStatus: 'AHEAD', form: 'unpublished', sentence };
  }
  if (ahead > 0 && behind > 0) {
    return { styleStatus: 'DIVERGED', form: 'label', sentence: `Diverged: ${ahead} to push, ${behind} to pull` };
  }
  if (ahead > 0) {
    return { styleStatus: 'AHEAD', form: 'push', sentence: `${commits(ahead)} to push` };
  }
  if (behind > 0) {
    return { styleStatus: 'BEHIND', form: 'pull', sentence: `${commits(behind)} to pull` };
  }
  return { styleStatus: 'UP_TO_DATE', form: 'label', sentence: syncStatusStyle('UP_TO_DATE').label };
}

/** Props for {@link GitConnectionStatusBar}. */
export interface GitConnectionStatusBarProperties {
  /** The connected repository's current status, or null when not connected (or still loading). */
  status: GitStatusDto | null;
  /** Whether the project has a connected git repository. When false, the bar renders nothing. */
  connected: boolean;
  /** True while the status is loading. */
  loading?: boolean;
  /** Whether the viewer may commit — shows the Commit button when true. */
  canCommit: boolean;
  /** Called when the Commit button is clicked. */
  onCommitClick: () => void;
  /**
   * The real ahead/behind commit counts from the behind-ahead endpoint, or null while unknown (not
   * yet loaded, or not connected). `status.ahead`/`status.behind` are a fixed-`0` placeholder and are
   * never rendered here.
   */
  behindAhead: BehindAheadDto | null;
  /** Whether the viewer may pull — shows the Pull button (when a pull is available) when true. */
  canPull: boolean;
  /** Called when the Pull button is clicked. */
  onPullClick: () => void;
  /** True while a pull is in flight — disables the Pull button. */
  pullPending?: boolean;
  /**
   * Called when the "Preview push" affordance is activated (shown only while `behindAhead.ahead > 0`).
   * Left undefined to hide the affordance entirely, e.g. while the caller has nothing to open yet.
   */
  onPreviewPushClick?: () => void;
  /** Whether the viewer may push — shows the Push button (when a push is available) when true. */
  canPush?: boolean;
  /** Called when the Push button is clicked. */
  onPushClick?: () => void;
  /** True while a push is in flight — disables the Push button. */
  pushPending?: boolean;
  /**
   * Called when "Check for updates" is activated — fetches the remote now rather than waiting for the
   * background refresh. Left undefined to hide the button.
   */
  onCheckForUpdates?: () => void;
  /** True while a requested check is running — disables the button and spins its icon. */
  checkingForUpdates?: boolean;
  /**
   * True while changed files are being re-read after an edit, an upload or a deletion. What the bar
   * shows may be a moment old, so it says it is checking instead of standing still.
   */
  refreshing?: boolean;
  /** Opens the commit history. Left undefined to leave History out of the menu. */
  onHistoryClick?: () => void;
  /**
   * Opens the discard confirmation. Left undefined when there is nothing the viewer may discard, which
   * leaves Discard changes out of the menu.
   */
  onDiscardClick?: () => void;
  /**
   * Opens the conflict resolver. While the repository is conflicted, "Resolve conflicts" replaces
   * every other primary action — nothing else can run until the conflicts are settled.
   */
  onResolveConflictsClick?: () => void;
}

/** Shown when Commit is disabled because the working tree matches the last commit. */
export const NOTHING_TO_COMMIT_HINT = 'Nothing to commit — no file has changed since the last commit';

/** Shown while the list of changed files is being re-read. */
export const CHECKING_FOR_CHANGES_HINT = 'Checking for changes…';

/** Which git action earns the one button beside the readout; every other applicable one goes in the menu. */
export type PrimaryGitAction = 'resolve' | 'pull' | 'commit' | 'push' | 'none';

/** The inputs {@link choosePrimaryGitAction} decides from. */
export interface PrimaryGitActionInputs {
  /** The repository is conflicted and a resolver entry point is available. */
  conflicted: boolean;
  /** Pull is permitted and the remote has commits the branch lacks. */
  pullAvailable: boolean;
  /** Commit is permitted. */
  canCommit: boolean;
  /** The working tree has changes a commit would record. */
  hasChangesToCommit: boolean;
  /** Push is permitted and would succeed in principle (ahead, not behind, credential accepted). */
  pushAvailable: boolean;
}

/**
 * Picks the header's single primary git action, in the order a member has to deal with things:
 * settle conflicts first (nothing else can run), then take in what teammates pushed, then record
 * local work, then publish it. With nothing to do, Commit stays as a disabled button saying so —
 * the place a member looks for it never moves. Pure and exported for unit testing.
 *
 * @param inputs - What is permitted and pending right now.
 * @returns The action to show as a button.
 */
export function choosePrimaryGitAction(inputs: PrimaryGitActionInputs): PrimaryGitAction {
  if (inputs.conflicted) return 'resolve';
  if (inputs.pullAvailable) return 'pull';
  if (inputs.canCommit && inputs.hasChangesToCommit) return 'commit';
  if (inputs.pushAvailable) return 'push';
  if (inputs.canCommit) return 'commit';
  return 'none';
}

/** Whether the working tree has anything a commit would record. */
function hasPendingChanges(status: GitStatusDto): boolean {
  return status.staged.length > 0 || status.unstaged.length > 0 || status.untracked.length > 0;
}

/** A count badge (↑2 / ↓3) whose accessible label names the count and its direction. */
function CountBadge({ count, direction }: { count: number; direction: 'ahead' | 'behind' }) {
  const Arrow = direction === 'ahead' ? ArrowUp : ArrowDown;
  return (
    <span className="flex items-center gap-0.5 tabular-nums" aria-label={`${count} commits ${direction}`}>
      <Arrow className="h-3 w-3" aria-hidden="true" />
      {count}
    </span>
  );
}

/**
 * The editor header's git cluster after the branch switcher: the sync readout, ONE primary action
 * button, and a "Git actions" menu holding everything else. Renders nothing for a project with no
 * connected git repository (a 404 from the status endpoint) — that is distinct from the rendered
 * `DISCONNECTED` sync status, which means a repo exists but its remote link is down.
 *
 * The primary action follows {@link choosePrimaryGitAction}. Commit is never offered when there is
 * nothing to commit: the button (or menu entry) is disabled and says so, derived from the live
 * working-tree status, which re-reads a few seconds after edits settle. One button plus a menu is what
 * keeps the header on one line at laptop widths; below the `2xl` breakpoint the button collapses to
 * its icon (except "Resolve conflicts", the one required step, which always shows its words) and the last-sync time lives in the readout's tooltip.
 * Accessible names are identical at every width and wherever an action is placed.
 */
export function GitConnectionStatusBar({
  status,
  connected,
  loading = false,
  canCommit,
  onCommitClick,
  behindAhead,
  canPull,
  onPullClick,
  pullPending = false,
  onPreviewPushClick,
  canPush = false,
  onPushClick,
  pushPending = false,
  onCheckForUpdates,
  checkingForUpdates = false,
  refreshing = false,
  onHistoryClick,
  onDiscardClick,
  onResolveConflictsClick,
}: GitConnectionStatusBarProperties): React.JSX.Element | null {
  if (!connected) return null;
  if (loading && !status) return null;
  if (!status) return null;

  const readout = describeSyncReadout(status.syncStatus, behindAhead);
  const syncStyle = syncStatusStyle(readout.styleStatus);
  const SyncIcon = SYNC_STATUS_ICON[readout.styleStatus];
  const lastSync = status.lastSyncAt ? formatRelativeTime(status.lastSyncAt) : null;
  const synced = `${readout.sentence} · ${lastSync ? `last synced ${lastSync}` : 'never synced'}`;
  const tooltip = refreshing ? `${CHECKING_FOR_CHANGES_HINT} ${synced}` : synced;
  const ahead = behindAhead?.ahead ?? 0;
  const behind = behindAhead?.behind ?? 0;
  // A rejected credential ("Reconnect needed"): the ahead count still reports commits from the last
  // known remote head, but a push would fail auth immediately. Suppress the Push affordance so the
  // owner is steered to reconnect rather than into a guaranteed auth failure. Keyed on the same sync
  // status that drives the "Reconnect needed" label so the affordance and the label never disagree.
  const needsReauth = status.syncStatus === 'NEEDS_REAUTH';
  const pushAvailable = canPush && !needsReauth && behindAhead !== null && behind === 0 && ahead > 0;
  const pullAvailable = canPull && behind > 0;
  const hasChangesToCommit = hasPendingChanges(status);
  const primary = choosePrimaryGitAction({
    conflicted: status.syncStatus === 'CONFLICTED' && onResolveConflictsClick !== undefined,
    pullAvailable,
    canCommit,
    hasChangesToCommit,
    pushAvailable,
  });

  const pushName = `ahead by ${ahead} — push available`;
  const pullName = `behind by ${behind} — pull available`;
  const nothingToCommitHint = refreshing ? CHECKING_FOR_CHANGES_HINT : NOTHING_TO_COMMIT_HINT;
  const commitHint = hasChangesToCommit ? undefined : nothingToCommitHint;

  const menu: GitMenuAction[] = [];
  if (canCommit && primary !== 'commit') {
    menu.push({
      key: 'commit',
      label: 'Commit',
      opens: 'dialog',
      icon: GitCommitHorizontal,
      onSelect: onCommitClick,
      disabled: !hasChangesToCommit,
      hint: commitHint,
    });
  }
  if (pushAvailable && primary !== 'push') {
    menu.push({
      key: 'push',
      label: pushPending ? 'Pushing…' : `Push ${ahead} commit${ahead === 1 ? '' : 's'}`,
      accessibleLabel: pushName,
      icon: Upload,
      onSelect: () => onPushClick?.(),
      disabled: pushPending,
    });
  }
  if (onPreviewPushClick && ahead > 0) {
    menu.push({ key: 'preview-push', label: 'Preview push', opens: 'dialog', icon: Eye, onSelect: onPreviewPushClick });
  }
  if (onCheckForUpdates) {
    menu.push({
      key: 'check',
      label: checkingForUpdates ? 'Checking for updates…' : 'Check for updates',
      icon: RefreshCw,
      iconClassName: checkingForUpdates ? 'animate-spin' : '',
      onSelect: onCheckForUpdates,
      disabled: checkingForUpdates,
      hint: lastSync ? `Last checked ${lastSync}` : 'Never checked',
      separatorBefore: menu.length > 0,
    });
  }
  if (onHistoryClick) {
    menu.push({ key: 'history', label: 'History', opens: 'dialog', icon: History, onSelect: onHistoryClick });
  }
  if (onDiscardClick) {
    menu.push({
      key: 'discard',
      label: 'Discard changes',
      opens: 'dialog',
      icon: Trash2,
      onSelect: onDiscardClick,
      separatorBefore: true,
    });
  }

  const readoutText = (
    <span className="flex min-w-0 items-center gap-1">
      {readout.form === 'push' && (
        <>
          <span className="tabular-nums" aria-label={`${ahead} commits ahead`}>{ahead}</span> to push
        </>
      )}
      {readout.form === 'pull' && (
        <>
          <span className="tabular-nums" aria-label={`${behind} commits behind`}>{behind}</span> to pull
        </>
      )}
      {readout.form === 'unpublished' && (
        <>
          Not published
          {ahead > 0 && <CountBadge count={ahead} direction="ahead" />}
        </>
      )}
      {readout.form === 'label' && (
        <>
          <span className="truncate">{syncStyle.label}</span>
          {ahead > 0 && <CountBadge count={ahead} direction="ahead" />}
          {behind > 0 && <CountBadge count={behind} direction="behind" />}
        </>
      )}
    </span>
  );

  return (
    <div className="flex min-w-0 items-center gap-1.5 text-sm">
      {onCheckForUpdates ? (
        // The readout doubles as the quickest way to check the remote, so it is a button like every
        // other one in the header; the refresh glyph and its name say what pressing it does.
        <Button
          size="toolbar"
          variant="outline"
          icon={refreshing ? <Loader2 className="animate-spin" /> : <SyncIcon className={syncStyle.className} />}
          busy={checkingForUpdates}
          onClick={onCheckForUpdates}
          aria-label={`${readout.sentence} — check for remote changes`}
          tooltip={`${tooltip}\nClick to check for remote changes`}
          data-testid="git-sync-readout"
        >
          <span className={`flex items-center gap-1.5 ${syncStyle.className}`}>
            {readoutText}
            {!checkingForUpdates && <RefreshCw className="text-muted-foreground" aria-hidden="true" />}
          </span>
        </Button>
      ) : (
        <Tooltip content={tooltip}>
          <span
            className={`flex h-8 min-w-0 items-center gap-1.5 whitespace-nowrap ${syncStyle.className}`}
            data-testid="git-sync-readout"
          >
            {refreshing ? (
              <Loader2 className="h-4 w-4 shrink-0 animate-spin" aria-hidden="true" />
            ) : (
              <SyncIcon className="h-4 w-4 shrink-0" aria-hidden="true" />
            )}
            {readoutText}
          </span>
        </Tooltip>
      )}
      <span className="hidden shrink-0 whitespace-nowrap text-muted-foreground min-[1800px]:inline">
        {lastSync ?? 'Never synced'}
      </span>
      {primary === 'resolve' && (
        <Button
          size="toolbar"
          variant="default"
          icon={<AlertTriangle />}
          opens="dialog"
          onClick={onResolveConflictsClick}
        >
          Resolve conflicts
        </Button>
      )}
      {primary === 'pull' && (
        <Button
          size="toolbar"
          variant="outline"
          icon={<GitPullRequestArrow />}
          collapsible
          opens="dialog"
          aria-label={pullName}
          busy={pullPending}
          onClick={onPullClick}
        >
          {pullPending ? 'Pulling…' : 'Pull'}
        </Button>
      )}
      {primary === 'push' && (
        <Button
          size="toolbar"
          variant="outline"
          icon={<Upload />}
          collapsible
          aria-label={pushName}
          busy={pushPending}
          onClick={onPushClick}
        >
          {pushPending ? 'Pushing…' : 'Push'}
        </Button>
      )}
      {primary === 'commit' && (
        <Button
          size="toolbar"
          variant="outline"
          icon={<GitCommitHorizontal />}
          collapsible
          opens="dialog"
          disabledReason={commitHint}
          onClick={onCommitClick}
        >
          Commit
        </Button>
      )}
      <GitActionsMenu actions={menu} />
    </div>
  );
}
