'use client';

import { useEffect, useRef, useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { FolderTree, GitCommitHorizontal, List, type LucideIcon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { cn } from '@/lib/utilities';
import { commitChanges, getGitStatus } from '@/lib/api/git';
import { ApiError } from '@/lib/api/transport';
import { IgnoredFilesSection } from './ignored-files-section';
import { PendingChangesList, type ChangesViewMode } from './pending-changes-list';
import { toChangeEntries, type ChangeEntry } from './pending-changes-model';

const MESSAGE_FIELD_ID = 'commit-dialog-message';

/** Where the changes list's flat/tree choice is remembered, per browser. */
export const CHANGES_VIEW_STORAGE_KEY = 'asciidocollab.commitDialog.changesView';

/** Reads the remembered flat/tree choice; a flat list when none is stored or storage is unavailable. */
function readChangesView(): ChangesViewMode {
  try {
    return localStorage.getItem(CHANGES_VIEW_STORAGE_KEY) === 'tree' ? 'tree' : 'list';
  } catch {
    return 'list';
  }
}

/** Remembers the flat/tree choice; a no-op when storage is unavailable. */
function rememberChangesView(view: ChangesViewMode): void {
  try {
    localStorage.setItem(CHANGES_VIEW_STORAGE_KEY, view);
  } catch {
    // Storage unavailable (private mode, quota) — the choice just lasts for this dialog.
  }
}

/** The flat-list / folder-tree switch above the changes list. */
function ChangesViewToggle({ view, onChange }: { view: ChangesViewMode; onChange: (view: ChangesViewMode) => void }) {
  const option = (value: ChangesViewMode, label: string, Icon: LucideIcon) => (
    <button
      type="button"
      aria-pressed={view === value}
      aria-label={label}
      title={label}
      onClick={() => onChange(value)}
      className={cn(
        'rounded-sm p-1 text-muted-foreground hover:bg-accent hover:text-foreground',
        view === value && 'bg-accent text-foreground',
      )}
    >
      <Icon className="h-3.5 w-3.5" aria-hidden="true" />
    </button>
  );
  return (
    <div role="group" aria-label="Show changes as" className="flex items-center gap-0.5">
      {option('list', 'Flat list', List)}
      {option('tree', 'Folder tree', FolderTree)}
    </div>
  );
}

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
  const [view, setView] = useState<ChangesViewMode>(readChangesView);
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

  const changeView = (next: ChangesViewMode) => {
    setView(next);
    rememberChangesView(next);
  };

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

      <form onSubmit={handleSubmit} className="mt-4 space-y-4">
        {error && (
          <div role="alert" className="rounded-md bg-destructive/10 p-2 text-sm text-destructive">
            {error}
          </div>
        )}

        <div className="space-y-2">
          <div className="flex items-center justify-between gap-2">
            <span className="text-sm font-medium">Changes to commit</span>
            {!loadingStatus && committable.length > 0 && (
              <span className="flex items-center gap-2">
                <span className="text-xs text-muted-foreground">
                  {selected.size} of {committable.length} selected
                </span>
                <ChangesViewToggle view={view} onChange={changeView} />
              </span>
            )}
          </div>
          {loadingStatus && <p className="text-sm text-muted-foreground">Loading changes…</p>}
          {!loadingStatus && committable.length === 0 && (
            <p className="text-sm text-muted-foreground">Nothing to commit.</p>
          )}
          {!loadingStatus && committable.length > 0 && (
            <PendingChangesList
              entries={committable}
              selected={selected}
              onSelectedChange={setSelected}
              view={view}
              disabled={pending}
            />
          )}
          {!loadingStatus && <IgnoredFilesSection projectId={projectId} />}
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

        <div className="flex justify-end gap-3 pt-2">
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
          className="fixed left-1/2 top-1/2 z-50 -translate-x-1/2 -translate-y-1/2 w-full max-w-2xl rounded-lg bg-background p-6 shadow-lg"
          onPointerDownOutside={(event) => event.preventDefault()}
          onEscapeKeyDown={(event) => event.preventDefault()}
        >
          <CommitForm projectId={projectId} open={open} onOpenChange={onOpenChange} onCommitted={onCommitted} />
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
