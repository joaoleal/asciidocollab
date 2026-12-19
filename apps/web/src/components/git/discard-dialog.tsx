'use client';

/**
 * Confirms throwing uncommitted work away: every uncommitted change (discard, the default), or the
 * uncommitted changes to one file that restoring it from an earlier commit overwrites (`mode:
 * 'restore'`). Neither can be undone, so the dialog never lets anyone confirm what they could not see:
 *
 * - Until the complete list of changes is here there is nothing to press, only "Checking for changes…".
 * - The list then stays exactly as shown, with every file's diff a click away. When the project changes
 *   meanwhile the button goes dead until the user has asked for the updated list ({@link useDiscardReview}).
 * - The request names the reviewed list by its fingerprint, and the server refuses it, throwing nothing
 *   away, when that is no longer what the project holds.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { CheckCircle2, Loader2, RefreshCw, RotateCcw, Trash2, TriangleAlert } from 'lucide-react';
import type { DiscardableChangeDto } from '@asciidocollab/shared';
import { AppDialog, type AppDialogTone } from '@/components/ui/app-dialog';
import { Button } from '@/components/ui/button';
import { ChangedFileDiff } from '@/components/git/changed-file-diff';
import { useDiscardReview, type DiscardReview } from '@/hooks/use-discard-review';
import { discardChanges } from '@/lib/api/git';
import { ApiError } from '@/lib/api/transport';
import { LANDING_UNFINISHED_MESSAGE } from '@/lib/git/landing-unfinished';
import { CHANGES_VIEW_STORAGE_KEY, FileList, FileListViewToggle, useRememberedFileListView } from './file-list';
import type { ChangeEntry, ChangeKind } from './pending-changes-model';

/** Which of the two irreversible actions the dialog is confirming. */
type DiscardMode = 'discard' | 'restore';

/** Said when a refused discard/restore has no more specific wording of its own, keyed by mode. */
const GENERIC_FAILURE: Record<DiscardMode, string> = {
  discard: "Couldn't discard the changes.",
  restore: "Couldn't restore the file.",
};

/**
 * Turns a refused discard/restore into the sentence shown on the confirm dialog, keyed by the
 * backend's typed error code rather than its prose — a reworded server message never silently
 * changes which advice is shown.
 */
export function describeDiscardFailure(caught: unknown, mode: DiscardMode): string {
  if (!(caught instanceof ApiError)) return GENERIC_FAILURE[mode];
  switch (caught.code) {
    case 'insufficient_role': {
      return mode === 'restore'
        ? 'You need editor access to restore this file.'
        : 'You need editor access to discard changes.';
    }
    case 'git_worker_unavailable': {
      return 'The git service is unavailable. Try again shortly.';
    }
    case 'repository_not_connected': {
      return 'This project has no connected repository.';
    }
    case 'git_operation_in_progress': {
      // The dialog stays open with the list intact, so the retry happens right here.
      return mode === 'restore'
        ? 'Another git operation is still running, so nothing was restored. Press Restore again when it finishes.'
        : 'Another git operation is still running, so nothing was discarded. Press Discard again when it finishes.';
    }
    case 'changes_not_settled': {
      return mode === 'restore'
        ? 'Recent changes are still being saved, so nothing was restored. Press Restore again in a moment.'
        : 'Recent changes are still being saved, so nothing was discarded. Press Discard again in a moment.';
    }
    case 'landing_unfinished': {
      return LANDING_UNFINISHED_MESSAGE;
    }
    default: {
      return GENERIC_FAILURE[mode];
    }
  }
}

/** Turns a refused read of the list into the sentence shown in place of it. */
function describeReviewFailure(caught: unknown): string {
  if (caught instanceof ApiError) {
    if (caught.code === 'insufficient_role') return 'You need editor access to discard changes.';
    if (caught.code === 'git_worker_unavailable') return 'The git service is unavailable. Try again shortly.';
    if (caught.code === 'repository_not_connected') return 'This project has no connected repository.';
  }
  return "Couldn't read the changes, so nothing can be discarded yet.";
}

/** Properties shared by both modes. */
interface DiscardDialogCommonProperties {
  /** The project the discard/restore action applies to. */
  projectId: string;
  /** Whether the dialog is currently shown. */
  open: boolean;
  /**
   * Called whenever the dialog asks to open or close.
   *
   * @param open - The visibility being requested.
   */
  onOpenChange: (open: boolean) => void;
  /** Called after a successful discard/restore, so the caller can refetch status/history. */
  onDone?: () => void;
}

/** Discard mode: throws away every uncommitted change in the project. */
export interface DiscardModeProperties extends DiscardDialogCommonProperties {
  /** Discriminates this as discard mode. Omitted defaults to discard. */
  mode?: 'discard';
}

/** Restore mode: restores one file's content from a given commit. */
export interface RestoreModeProperties extends DiscardDialogCommonProperties {
  /** Discriminates this as restore mode. */
  mode: 'restore';
  /** The file to restore. */
  path: string;
  /** The commit to restore `path`'s content from. */
  commit: string;
}

/** Props for {@link DiscardDialog} — discard mode (default) or restore mode (`mode: 'restore'`, `path` + `commit`). */
export type DiscardDialogProperties = DiscardModeProperties | RestoreModeProperties;

/** The kinds in the order they are counted out, with the word for each; a new file is new either way. */
const COUNTED_KINDS: ReadonlyArray<{ word: string; kinds: readonly ChangeKind[] }> = [
  { word: 'modified', kinds: ['modified'] },
  { word: 'deleted', kinds: ['deleted'] },
  { word: 'new', kinds: ['added', 'untracked'] },
  { word: 'renamed', kinds: ['renamed'] },
  { word: 'copied', kinds: ['copied'] },
];

/** "1 file" / "1,500 files". */
function filesText(count: number): string {
  return `${count.toLocaleString('en')} ${count === 1 ? 'file' : 'files'}`;
}

/** "2 modified, 1 deleted": how many changes there are of each kind present. */
function kindsText(entries: readonly ChangeEntry[]): string {
  return COUNTED_KINDS.flatMap(({ word, kinds }) => {
    const count = entries.filter((entry) => kinds.includes(entry.kind)).length;
    return count === 0 ? [] : [`${count.toLocaleString('en')} ${word}`];
  }).join(', ');
}

/** One change at stake, as the file list shows it. */
function toEntry(change: DiscardableChangeDto): ChangeEntry {
  const kind: ChangeKind = change.changeType === 'removed' ? 'deleted' : change.changeType;
  return {
    path: change.path,
    ...(change.previousPath === undefined ? {} : { previousPath: change.previousPath }),
    kind: change.untracked ? 'untracked' : kind,
  };
}

/** Why the confirm button cannot be pressed right now, or null when what is on screen is all there is. */
function whyNotYet(review: DiscardReview, mode: DiscardMode): string | null {
  switch (review.state) {
    case 'checking':
    case 'waiting': {
      return 'Wait until the complete list of changes is shown';
    }
    case 'rechecking': {
      return 'Checking whether the list is still complete';
    }
    case 'outdated': {
      return 'Review the updated list first';
    }
    case 'failed': {
      return 'The changes could not be read';
    }
    case 'current': {
      return mode === 'discard' && review.preview?.changes.length === 0 ? 'There is nothing to discard' : null;
    }
  }
}

/** The stretch before the first list: visibly working, and saying on what. */
function CheckingForChanges({ waiting }: { waiting: boolean }) {
  return (
    <div role="status" className="flex items-start gap-3 rounded-md border bg-muted/40 p-4 text-sm">
      <Loader2 className="mt-0.5 h-4 w-4 shrink-0 animate-spin text-primary" aria-hidden="true" />
      <span>
        <strong className="block font-medium">Checking for changes…</strong>
        <span className="text-muted-foreground">
          {waiting
            ? 'Recent changes are still being saved. The list appears as soon as all of them are in it.'
            : 'The list appears once every recent change is in it.'}
        </span>
      </span>
    </div>
  );
}

/** Says, above the list, that the project moved on since the list was shown, and what to do about it. */
function ReviewNotice({ review, refused, mode }: { review: DiscardReview; refused: boolean; mode: DiscardMode }) {
  const nothingDone = `Nothing was ${mode === 'restore' ? 'restored' : 'discarded'}: `;
  if (review.state === 'outdated') {
    return (
      <div
        role="alert"
        className="flex shrink-0 flex-wrap items-center gap-3 rounded-md border border-[hsl(var(--warning-border))] bg-[hsl(var(--warning-bg))] p-2 text-sm text-[hsl(var(--warning))]"
      >
        <TriangleAlert className="h-4 w-4 shrink-0" aria-hidden="true" />
        <span className="min-w-0 flex-1">
          {refused ? `${nothingDone}the` : 'The'} files changed since this list was shown. Review the updated list before
          you decide.
        </span>
        <Button size="toolbar" variant="outline" icon={<RefreshCw />} onClick={review.showLatest}>
          Review the updated list
        </Button>
      </div>
    );
  }
  if (review.state === 'rechecking') {
    return (
      <p role="status" className="flex shrink-0 items-center gap-2 rounded-md border bg-muted/40 p-2 text-sm">
        <Loader2 className="h-4 w-4 shrink-0 animate-spin" aria-hidden="true" />
        {refused ? `${nothingDone}the files changed.` : 'Something in the project changed.'} Checking the list again…
      </p>
    );
  }
  if (refused) {
    return (
      <p role="status" className="shrink-0 rounded-md border bg-muted/40 p-2 text-sm">
        {nothingDone}the files were changing. The list below is up to date again.
      </p>
    );
  }
  return null;
}

/** The changes at stake: the list, and beside it the diff of the file picked in it. */
function ChangesAtStake({
  projectId,
  entries,
  fingerprint,
  restoredFrom,
}: {
  projectId: string;
  entries: readonly ChangeEntry[];
  fingerprint: string;
  /** The commit the file is restored from; undefined when discarding. */
  restoredFrom: string | undefined;
}) {
  const [view, changeView] = useRememberedFileListView(CHANGES_VIEW_STORAGE_KEY, 'list');
  const [picked, setPicked] = useState<string | null>(null);
  const shown = entries.find((entry) => entry.path === picked) ?? entries[0];
  return (
    <div className="flex min-h-0 flex-1 gap-4">
      {restoredFrom === undefined && (
        <div className="flex min-h-0 w-80 shrink-0 flex-col gap-2">
          <div className="flex shrink-0 items-center justify-between gap-2">
            <span className="min-w-0 text-sm">
              <strong className="font-medium">{filesText(entries.length)}</strong>{' '}
              <span className="text-muted-foreground">({kindsText(entries)})</span>
            </span>
            <FileListViewToggle view={view} onChange={changeView} />
          </div>
          <div className="min-h-0 flex-1 overflow-hidden rounded-md border">
            <FileList
              entries={entries}
              view={view}
              label="Files to discard"
              activePath={shown.path}
              onActivate={(entry) => setPicked(entry.path)}
            />
          </div>
        </div>
      )}
      <section aria-label="What changes" className="flex min-h-0 min-w-0 flex-1 flex-col">
        <div className="min-h-0 flex-1 overflow-hidden rounded-md border">
          <ChangedFileDiff
            projectId={projectId}
            file={{ path: shown.path, ...(shown.previousPath === undefined ? {} : { oldPath: shown.previousPath }) }}
            revision={fingerprint}
            undone={
              restoredFrom === undefined
                ? { afterHeading: 'After discarding' }
                : { afterHeading: 'After restoring', commit: restoredFrom }
            }
          />
        </div>
      </section>
    </div>
  );
}

/** The tone and the sentence naming the loss — only once it is known what there is to lose. */
function toneFor(entries: readonly ChangeEntry[], properties: DiscardDialogProperties): AppDialogTone {
  if (entries.length === 0) return {};
  return {
    tone: 'destructive',
    risk:
      properties.mode === 'restore'
        ? `Uncommitted changes to ${properties.path}, by anyone in the project, are lost for good.`
        : `Uncommitted changes to ${filesText(entries.length)}, by anyone in the project, are lost for good: ${kindsText(entries)}.`,
  };
}

/** One opening of the dialog: its review, its request and its error start fresh every time. */
function OpenDiscardDialog(properties: DiscardDialogProperties) {
  const { projectId, onOpenChange, onDone } = properties;
  const mode: DiscardMode = properties.mode ?? 'discard';
  const restore = properties.mode === 'restore' ? { path: properties.path, commit: properties.commit } : undefined;
  const review = useDiscardReview(projectId, restore);
  const [pending, setPending] = useState(false);
  const [refused, setRefused] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { preview } = review;
  const entries = useMemo(() => preview?.changes.map((change) => toEntry(change)) ?? [], [preview]);

  // Whether this dialog is still on screen, so a request that settles after it was dismissed never
  // touches state on its way out.
  const onScreen = useRef(true);
  useEffect(() => {
    onScreen.current = true;
    return () => {
      onScreen.current = false;
    };
  }, []);

  // While the request runs the project changes because of it; only its outcome matters then.
  const blocked = pending ? null : whyNotYet(review, mode);

  const confirm = async () => {
    if (preview === null || blocked !== null || pending) return;
    setPending(true);
    setRefused(false);
    setError(null);
    const { fingerprint } = preview;
    try {
      await discardChanges(
        projectId,
        restore === undefined ? { paths: entries.map((entry) => entry.path), fingerprint } : { ...restore, fingerprint },
      );
      if (!onScreen.current) return;
      onDone?.();
      onOpenChange(false);
    } catch (caughtError) {
      if (!onScreen.current) return;
      if (caughtError instanceof ApiError && caughtError.code === 'changes_outdated') {
        setRefused(true);
        review.recheck();
      } else {
        setError(describeDiscardFailure(caughtError, mode));
      }
    } finally {
      if (onScreen.current) setPending(false);
    }
  };

  const restoring = properties.mode === 'restore';
  const title = restoring
    ? 'Restore this file from an earlier commit?'
    : (entries.length === 0
      ? 'Discard changes?'
      : `Discard changes to ${entries.length === 1 ? 'this file' : filesText(entries.length)}?`);
  const description = restoring
    ? `Replaces ${properties.path} with its content from commit ${properties.commit.slice(0, 7)}.`
    : 'Puts every file back to the last commit. New files are deleted, deleted files come back.';
  const failure = review.state === 'failed' ? describeReviewFailure(review.failure) : null;

  return (
    <AppDialog
      open
      onOpenChange={onOpenChange}
      icon={restoring ? RotateCcw : Trash2}
      title={title}
      description={description}
      size={entries.length === 0 ? 'md' : 'full'}
      body={entries.length === 0 ? 'scroll' : 'fill'}
      error={error ?? failure}
      data-testid="discard-dialog"
      {...toneFor(entries, properties)}
      footer={
        <>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabledReason={pending && 'The request is already running'}>
            Cancel
          </Button>
          {failure !== null && (
            <Button variant="outline" icon={<RefreshCw />} onClick={review.recheck}>
              Try again
            </Button>
          )}
          <Button
            variant="destructive"
            icon={restoring ? <RotateCcw /> : <Trash2 />}
            busy={pending}
            disabledReason={blocked}
            onClick={() => void confirm()}
          >
            {restoring ? (pending ? 'Restoring…' : 'Restore') : (pending ? 'Discarding…' : 'Discard')}
          </Button>
        </>
      }
    >
      {(review.state === 'checking' || review.state === 'waiting') && (
        <CheckingForChanges waiting={review.state === 'waiting'} />
      )}
      {preview !== null && !pending && <ReviewNotice review={review} refused={refused} mode={mode} />}
      {preview !== null && entries.length === 0 && (
        <p className="flex items-center gap-2 text-sm">
          <CheckCircle2 className="h-4 w-4 shrink-0 text-[hsl(var(--success))]" aria-hidden="true" />
          {restoring
            ? 'This file has no uncommitted changes, so nothing is lost.'
            : 'Nothing to discard: every file matches the last commit.'}
        </p>
      )}
      {preview !== null && entries.length > 0 && (
        <ChangesAtStake projectId={projectId} entries={entries} fingerprint={preview.fingerprint} restoredFrom={restore?.commit} />
      )}
    </AppDialog>
  );
}

/**
 * Confirms before throwing away uncommitted changes, or restoring one file from an earlier commit.
 * Escape and outside clicks never dismiss it; only its buttons do. Nothing is read while it is closed.
 *
 * @param properties - The project, the visibility, and for a restore the file and commit.
 * @returns The open dialog, or null.
 */
export function DiscardDialog(properties: DiscardDialogProperties) {
  if (!properties.open) return null;
  return <OpenDiscardDialog {...properties} />;
}
