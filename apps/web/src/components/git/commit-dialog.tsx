'use client';

import { useEffect, useRef, useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { GitCommitHorizontal } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { commitChanges, getGitStatus } from '@/lib/api/git';
import { ApiError } from '@/lib/api/transport';
import { GitDialogError } from './git-dialog-error';
import { IgnoredFilesSection } from './ignored-files-section';
import { CHANGES_VIEW_STORAGE_KEY, FileList, FileListViewToggle, useRememberedFileListView } from './file-list';
import { toChangeEntries, type ChangeEntry } from './pending-changes-model';

const MESSAGE_FIELD_ID = 'commit-dialog-message';

/** Said when a commit is refused for a reason with no more specific wording of its own. */
const GENERIC_COMMIT_FAILURE = "Couldn't create the commit.";

/**
 * Turns a refused commit into the sentence shown on the form, keyed by the backend's typed
 * `GitErrorDto`/git-worker error code rather than its prose — a reworded server message never
 * silently changes which advice is shown.
 */
function describeCommitFailure(caught: unknown): string {
  if (!(caught instanceof ApiError)) return GENERIC_COMMIT_FAILURE;
  switch (caught.code) {
    case 'empty_commit_message': {
      return 'A commit message is required.';
    }
    case 'nothing_staged': {
      return 'There are no staged changes to commit.';
    }
    case 'git_operation_in_progress': {
      return 'A git operation is already in progress. Try again shortly.';
    }
    case 'live_content_flush_failed': {
      const path = typeof caught.details?.path === 'string' ? caught.details.path : null;
      return path
        ? `Couldn't read the latest content for "${path}" — try again.`
        : "Couldn't read the latest content for a file — try again.";
    }
    case 'insufficient_role': {
      return 'You need editor access to commit.';
    }
    case 'git_worker_unavailable': {
      return 'The git service is unavailable. Try again shortly.';
    }
    case 'commit_hook_rejected': {
      // The server already reduced the hook's output to one sanitized, length-capped line.
      const hookMessage = typeof caught.details?.hookMessage === 'string' ? caught.details.hookMessage.trim() : '';
      return hookMessage.length > 0
        ? `A repository hook refused the commit: ${hookMessage}`
        : 'A repository hook refused the commit.';
    }
    case 'git_command_failed': {
      return "Git couldn't create the commit. Nothing was committed; try again, and if it keeps failing ask an administrator to check the git service log.";
    }
    default: {
      return GENERIC_COMMIT_FAILURE;
    }
  }
}

interface CommitFormProperties {
  projectId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCommitted?: () => void;
}

/**
 * The dialog's interactive body: fetches the pending changes on open, then submits a commit
 * message against them. Lives in its own component, same as the import form, so state (the typed
 * message, any error) never survives a close/reopen.
 */
function CommitForm({ projectId, open, onOpenChange, onCommitted }: CommitFormProperties) {
  const [committable, setCommittable] = useState<ChangeEntry[]>([]);
  const [selected, setSelected] = useState<ReadonlySet<string>>(() => new Set());
  const [view, changeView] = useRememberedFileListView(CHANGES_VIEW_STORAGE_KEY, 'list');
  const [loadingStatus, setLoadingStatus] = useState(true);
  const [message, setMessage] = useState('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Whether this form is still on screen, so a request that settles after the dialog was
  // dismissed never touches state on its way out.
  const onScreen = useRef(true);
  useEffect(() => {
    onScreen.current = true;
    return () => {
      onScreen.current = false;
    };
  }, []);

  useEffect(() => {
    if (!open) return;
    setLoadingStatus(true);
    setError(null);
    getGitStatus(projectId)
      .then((status) => {
        if (!onScreen.current) return;
        // Everything a commit would include: staged ∪ unstaged ∪ untracked, one entry per path, all
        // selected to start with. Conflicted changes are excluded — they are resolved through the
        // merge flow, never by a plain commit.
        const entries = toChangeEntries(status);
        setCommittable(entries);
        setSelected(new Set(entries.map((entry) => entry.path)));
      })
      .catch(() => {
        if (!onScreen.current) return;
        setCommittable([]);
        setSelected(new Set());
        setError('Failed to load changes.');
      })
      .finally(() => {
        if (onScreen.current) setLoadingStatus(false);
      });
  }, [open, projectId]);

  const trimmedMessage = message.trim();
  const canSubmit = trimmedMessage.length > 0 && selected.size > 0 && !pending;
  const allSelected = selected.size === committable.length;

  const handleSubmit = async (event: React.SyntheticEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!canSubmit) return;
    setPending(true);
    setError(null);
    try {
      // Everything selected commits the whole pending set, exactly as before selection existed; a
      // partial selection names its paths so nothing else is swept into the commit.
      await (allSelected
        ? commitChanges(projectId, trimmedMessage)
        : commitChanges(projectId, trimmedMessage, [...selected]));
      if (!onScreen.current) return;
      onCommitted?.();
      onOpenChange(false);
    } catch (caughtError) {
      if (!onScreen.current) return;
      setError(describeCommitFailure(caughtError));
    } finally {
      if (onScreen.current) setPending(false);
    }
  };

  return (
    <>
      <Dialog.Title className="flex items-center gap-2 text-lg font-semibold">
        <GitCommitHorizontal className="h-5 w-5 text-primary" aria-hidden="true" />
        Commit changes
      </Dialog.Title>
      <Dialog.Description className="mt-2 text-sm text-muted-foreground">
        Enter a message to commit your changes.
      </Dialog.Description>

      <form onSubmit={handleSubmit} className="mt-4 flex min-h-0 flex-1 flex-col gap-4">
        {/* Only the lists scroll: the title, the message and the buttons stay put, and the dialog never
            grows past the viewport, whatever the number of changes or ignored entries. */}
        <div data-testid="commit-dialog-body" className="min-h-0 flex-1 overflow-y-auto px-0.5">
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-sm font-medium">Changes to commit</span>
              {!loadingStatus && committable.length > 0 && (
                <span className="flex items-center gap-2">
                  <span className="text-xs text-muted-foreground">
                    {selected.size} of {committable.length} selected
                  </span>
                  <FileListViewToggle view={view} onChange={changeView} />
                </span>
              )}
            </div>
            {loadingStatus && <p className="text-sm text-muted-foreground">Loading changes…</p>}
            {!loadingStatus && committable.length === 0 && (
              <p className="text-sm text-muted-foreground">Nothing to commit.</p>
            )}
            {!loadingStatus && committable.length > 0 && (
              <FileList
                entries={committable}
                view={view}
                label="Changes to commit"
                selection={{ selected, onChange: setSelected, disabled: pending }}
                testId="pending-changes-list"
              />
            )}
            {!loadingStatus && <IgnoredFilesSection projectId={projectId} view={view} />}
          </div>
        </div>

        <div className="space-y-2">
          <Label htmlFor={MESSAGE_FIELD_ID}>Commit message</Label>
          <textarea
            id={MESSAGE_FIELD_ID}
            value={message}
            onChange={(event) => setMessage(event.target.value)}
            placeholder="Describe your changes"
            rows={3}
            disabled={pending}
            className="flex w-full rounded-md border border-input bg-background px-3 py-2 text-sm ring-offset-background placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50"
          />
        </div>

        <GitDialogError message={error} />

        <div className="flex shrink-0 justify-end gap-3">
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={pending}>
            Cancel
          </Button>
          <Button type="submit" disabled={!canSubmit}>
            {pending ? 'Committing…' : 'Commit'}
          </Button>
        </div>
      </form>
    </>
  );
}

/** Props for {@link CommitDialog}. */
export interface CommitDialogProperties {
  /** The project whose pending changes are being committed. */
  projectId: string;
  /** Whether the dialog is currently shown. */
  open: boolean;
  /**
   * Called whenever the dialog asks to open or close.
   *
   * @param open - The visibility being requested.
   */
  onOpenChange: (open: boolean) => void;
  /** Called after a commit succeeds, so the caller can refresh git status/tree-status badges. */
  onCommitted?: () => void;
}

/**
 * Reviews the project's pending changes and commits them with a typed message. Escape and outside
 * clicks never dismiss it — same as the import dialog — so a message being typed is never lost to
 * a stray click; only the explicit Cancel button (or a successful commit) closes it.
 */
export function CommitDialog({ projectId, open, onOpenChange, onCommitted }: CommitDialogProperties) {
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 bg-black/50 z-50" />
        <Dialog.Content
          className="fixed left-1/2 top-1/2 z-50 flex max-h-[calc(100dvh-2rem)] w-full max-w-2xl -translate-x-1/2 -translate-y-1/2 flex-col rounded-lg bg-background p-6 shadow-lg"
          onPointerDownOutside={(event) => event.preventDefault()}
          onEscapeKeyDown={(event) => event.preventDefault()}
        >
          <CommitForm projectId={projectId} open={open} onOpenChange={onOpenChange} onCommitted={onCommitted} />
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
