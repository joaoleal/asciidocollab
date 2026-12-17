'use client';

/**
 * Dialog for resolving the merge conflicts of a paused pull or branch switch. The conflicting files are listed in the
 * shared git file list (windowed, flat or as a folder tree, so hundreds of files stay navigable),
 * with how many are resolved and buttons that jump to the previous/next unresolved one. Beside the
 * list is the selected file: take one side for the whole file, or (for a text file) open the
 * three-way merge editor, which widens the dialog to nearly the whole viewport while the list stays
 * in reach. Complete is disabled until every file is resolved; Undo returns to the state before the
 * operation. Every operation-specific word comes from `sideLabels`, so the component never branches
 * on the operation kind.
 *
 * Shaped like the other git dialogs (`PullDialog`, `BranchSwitchDialog`): Escape and outside clicks
 * never dismiss it, since a stray click losing track of which files are resolved would be worse than
 * a slightly stickier dialog, and anything refused is said once, in the error region above the
 * dialog's buttons (`GitDialogError`).
 */
import { useEffect, useId, useMemo, useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import {
  AlertTriangle,
  ArrowLeftToLine,
  ArrowRightToLine,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Circle,
  Columns3,
  FileStack,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { ConflictMergeEditor } from '@/components/git/conflict-merge-editor';
import { GitDialogError } from '@/components/git/git-dialog-error';
import {
  CONFLICTS_VIEW_STORAGE_KEY,
  FileList,
  FileListViewToggle,
  useRememberedFileListView,
} from '@/components/git/file-list';
import { treeOrder, type FileListEntry } from '@/components/git/pending-changes-model';
import { ApiError } from '@/lib/api/transport';
import { DEFAULT_CONFLICT_SIDE_LABELS, type ConflictSideLabels } from '@/lib/git/conflict-side-labels';
import type { ConflictResolution, ConflictSummaryDto } from '@asciidocollab/shared';
import type { ConflictsMessage } from '@/hooks/use-conflicts';

/**
 * Turns a refused complete/undo into the sentence shown in the panel, keyed by the backend's typed
 * error code rather than its prose.
 *
 * @param caught - What the complete/undo request threw.
 * @param labels - The paused operation's wording, so the sentence names a pull or a branch switch.
 * @returns The sentence to show in the panel's error region.
 */
export function describeCompleteFailure(
  caught: unknown,
  labels: ConflictSideLabels = DEFAULT_CONFLICT_SIDE_LABELS,
): string {
  const genericFailure = `Couldn't complete the ${labels.operation}.`;
  if (!(caught instanceof ApiError)) return genericFailure;
  switch (caught.code) {
    case 'insufficient_role': {
      return 'You need editor access to do this.';
    }
    case 'git_worker_unavailable': {
      return 'The git service is unavailable. Try again shortly.';
    }
    case 'repository_not_connected': {
      return 'This project has no connected repository.';
    }
    case 'unresolved_conflicts': {
      return 'Every conflicting file must be resolved first.';
    }
    case 'nothing_to_undo': {
      return `There is no paused ${labels.operation} to undo.`;
    }
    default: {
      return genericFailure;
    }
  }
}

/** Said when a refused resolve has no more specific wording of its own. */
const GENERIC_CONFLICT_FAILURE = "Couldn't resolve this file.";

/**
 * Turns a refused per-file resolve (one side for the whole file, or a saved merge) into the sentence
 * shown in the error region after the file's path, keyed by the backend's typed error code rather
 * than its prose.
 */
export function describeConflictFailure(caught: unknown): string {
  if (!(caught instanceof ApiError)) return GENERIC_CONFLICT_FAILURE;
  switch (caught.code) {
    case 'insufficient_role': {
      return 'You need editor access to resolve conflicts.';
    }
    case 'git_worker_unavailable': {
      return 'The git service is unavailable. Try again shortly.';
    }
    case 'repository_not_connected': {
      return 'This project has no connected repository.';
    }
    case 'validation_error': {
      return 'Enter the merged content before saving.';
    }
    default: {
      return GENERIC_CONFLICT_FAILURE;
    }
  }
}

/** A conflicting file's resolved/unresolved badge style: the tokenized className plus its label. */
export interface ConflictBadgeStyle {
  /** Tailwind classes for the badge's text color, built from design tokens only. */
  className: string;
  /** Human-readable label — both the accessible name and the visible text. */
  label: string;
}

/**
 * Maps a conflicting file's resolved flag to its rendered badge style. Pure and exported for unit
 * testing, kept JSX-free so it can be tested without rendering (mirrors `syncStatusStyle`).
 */
export function conflictBadgeStyle(resolved: boolean): ConflictBadgeStyle {
  return resolved
    ? { className: 'text-[hsl(var(--success))]', label: 'Resolved' }
    : { className: 'text-muted-foreground', label: 'Unresolved' };
}

/**
 * The unresolved file after (or before) `from` in the given order, wrapping; null when none is left.
 *
 * @param files - Every conflicting file, in the order the list shows them.
 * @param from - Where to start; the search begins just past it.
 * @param direction - `1` for next, `-1` for previous.
 * @returns The found file's path, or null.
 */
export function nextUnresolvedFile(files: readonly ConflictSummaryDto[], from: string | null, direction: 1 | -1): string | null {
  const count = files.length;
  if (count === 0) return null;
  const start = from === null ? -1 : files.findIndex((file) => file.path === from);
  const origin = start === -1 ? (direction === 1 ? count - 1 : 0) : start;
  for (let step = 1; step <= count; step++) {
    const file = files[(((origin + direction * step) % count) + count) % count];
    if (!file.resolved) return file.path;
  }
  return null;
}

/** What the details say about a file while its merge editor is closed. */
function fileGuidance(file: ConflictSummaryDto): string {
  if (file.isBinary) return 'This is a binary file, so it has no lines to merge — use one side for the whole file.';
  if (file.resolved) return 'Resolved. You can still change how: open the merge editor again, or use one side for the whole file.';
  return 'Open the merge editor to settle the file conflict by conflict, or use one side for the whole file.';
}

function progressText(resolved: number, total: number): string {
  if (resolved === total && total > 1) return `All ${total} files resolved`;
  return `${resolved} of ${total} ${total === 1 ? 'file' : 'files'} resolved`;
}

/** Props for {@link ConflictPanel}. */
export interface ConflictPanelProperties {
  /** The project whose conflicts are being resolved. */
  projectId: string;
  /** Whether the dialog is currently shown. */
  open: boolean;
  /**
   * Called whenever the dialog asks to open or close.
   *
   * @param open - The visibility being requested.
   */
  onOpenChange: (open: boolean) => void;
  /** Every currently conflicting file. */
  files: ConflictSummaryDto[];
  /** True while the conflict list is loading. */
  loading: boolean;
  /** A genuinely unexpected load failure, or null. */
  error: string | null;
  /** Whether every conflicting file has been resolved — gates the Complete button. */
  allResolved: boolean;
  /**
   * Resolves one file.
   *
   * @param path - The conflicting file's project-relative path.
   * @param resolution - How to resolve it.
   * @param mergedContent - The final merged text; only meaningful for `'merged'`.
   */
  resolve: (path: string, resolution: ConflictResolution, mergedContent?: string) => Promise<void>;
  /** Completes the paused operation. Disabled by the caller until `allResolved`. */
  complete: () => void;
  /** Abandons the paused operation, reverting the working tree. */
  undo: () => void;
  /** True while a complete/undo is starting or its operation is being polled. */
  completing: boolean;
  /** The outcome message from the most recent complete/undo attempt that did not simply succeed, or null. */
  message: ConflictsMessage | null;
  /**
   * Whose version each side holds and what the paused operation is called, for the merge editor's panes,
   * every side action and the panel's own buttons and instructions; neutral wording when omitted.
   */
  sideLabels?: ConflictSideLabels;
}

/**
 * Lists the project's currently conflicting files and drives their resolution: one side for the
 * whole file, or (for a text file) the three-way merge editor. The Complete button stays disabled
 * until every file is resolved — completing early would ask the server to finish a pull still
 * carrying unresolved conflicts, which it refuses.
 */
export function ConflictPanel({
  projectId,
  open,
  onOpenChange,
  files,
  loading,
  error,
  allResolved,
  resolve,
  complete,
  undo,
  completing,
  message,
  sideLabels = DEFAULT_CONFLICT_SIDE_LABELS,
}: ConflictPanelProperties) {
  const headingId = useId();
  const [view, rememberView] = useRememberedFileListView(CONFLICTS_VIEW_STORAGE_KEY, 'list');
  const [selectedPath, setSelectedPath] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [pendingSwitch, setPendingSwitch] = useState<string | null>(null);
  const [resolvingPath, setResolvingPath] = useState<string | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);
  // The file just resolved: once the list reports it resolved, the panel moves on to the next one.
  const [advanceFrom, setAdvanceFrom] = useState<string | null>(null);

  const entries = useMemo<FileListEntry[]>(
    () => files.map((file) => ({ path: file.path, kind: file.resolved ? 'resolved' : 'conflicted' })),
    [files],
  );
  // The files in the order the list shows them, so "next" and "previous" walk what the user sees.
  const orderedFiles = useMemo(() => {
    if (view === 'list') return files;
    const byPath = new Map(files.map((file) => [file.path, file]));
    return treeOrder(entries).flatMap((entry) => byPath.get(entry.path) ?? []);
  }, [view, files, entries]);
  const resolvedCount = useMemo(() => files.filter((file) => file.resolved).length, [files]);
  const selected =
    files.find((file) => file.path === selectedPath) ??
    orderedFiles.find((file) => !file.resolved) ??
    orderedFiles[0] ??
    null;
  const hasUnresolved = resolvedCount < files.length;

  const select = (path: string) => {
    const target = files.find((file) => file.path === path);
    setSelectedPath(path);
    setPendingSwitch(null);
    setDirty(false);
    setFileError(null);
    if (!target || target.isBinary) setEditing(false);
  };

  // Switching files throws away an unsaved merge, so that asks first.
  // Changing the layout keeps the open file: only an unpicked default would follow the new order.
  const changeView = (next: typeof view) => {
    if (selected) setSelectedPath(selected.path);
    rememberView(next);
  };

  const requestSelect = (path: string) => {
    if (path === selected?.path) return;
    if (editing && dirty) {
      setPendingSwitch(path);
      return;
    }
    select(path);
  };

  useEffect(() => {
    if (advanceFrom === null) return;
    const done = files.find((file) => file.path === advanceFrom);
    if (done && !done.resolved) return;
    setAdvanceFrom(null);
    if (selected?.path !== advanceFrom) return;
    const next = nextUnresolvedFile(orderedFiles, advanceFrom, 1);
    if (next === null) {
      setEditing(false);
      setDirty(false);
      return;
    }
    const target = files.find((file) => file.path === next);
    setSelectedPath(next);
    setDirty(false);
    if (!target || target.isBinary) setEditing(false);
  }, [advanceFrom, files, orderedFiles, selected?.path]);

  // Returns the underlying resolve promise so the merge editor's Save button can stay disabled until
  // the network call settles. A failure is surfaced in the error region and re-thrown, so the
  // awaiting caller sees the rejection rather than mistaking a failed resolve for a completed one.
  const runResolve = async (path: string, resolution: ConflictResolution, mergedContent?: string): Promise<void> => {
    setResolvingPath(path);
    setFileError(null);
    try {
      await resolve(path, resolution, mergedContent);
      setDirty(false);
      setAdvanceFrom(path);
    } catch (caughtError: unknown) {
      setFileError(`${path}: ${describeConflictFailure(caughtError)}`);
      throw caughtError;
    } finally {
      setResolvingPath(null);
    }
  };

  // Whole-file actions have no awaiting caller, so start the resolve and swallow the rejection here —
  // the failure is already shown in the error region by `runResolve`.
  const startResolve = (path: string, resolution: ConflictResolution) => {
    void runResolve(path, resolution).catch(() => {
      // Already surfaced in the error region.
    });
  };

  const errorText = fileError ?? (message?.tone === 'error' ? message.text : null) ?? (loading ? null : error);
  const badge = selected ? conflictBadgeStyle(selected.resolved) : null;
  const BadgeIcon = selected?.resolved ? CheckCircle2 : Circle;
  const pending = selected !== null && resolvingPath === selected.path;
  const showEditor = editing && selected !== null && !selected.isBinary;

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 bg-black/50 z-50" />
        <Dialog.Content
          // A fixed-height column that never scrolls itself: the file list and the merge panes scroll
          // inside themselves, so the actions stay in view at any window size. A three-pane merge needs
          // the room, so the dialog grows to nearly the full viewport while one is open.
          className={`fixed left-1/2 top-1/2 z-50 flex -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-lg bg-background shadow-lg ${
            showEditor ? 'h-[96vh] w-[96vw] max-w-[96vw] p-5' : 'h-[min(40rem,calc(100dvh-2rem))] w-full max-w-4xl p-6'
          }`}
          onPointerDownOutside={(event) => event.preventDefault()}
          onEscapeKeyDown={(event) => event.preventDefault()}
        >
          <Dialog.Title className="flex items-center gap-2 text-lg font-semibold">
            <AlertTriangle className="h-5 w-5 text-destructive" aria-hidden="true" />
            Resolve conflicts
          </Dialog.Title>
          <Dialog.Description className="mt-2 text-sm text-muted-foreground">
            {sideLabels.instructions}
          </Dialog.Description>

          {message && message.tone !== 'error' && (
            <p role="status" className="mt-3 rounded-md bg-muted p-2 text-sm text-muted-foreground">
              {message.text}
            </p>
          )}

          <div className="mt-4 flex min-h-0 flex-1 gap-4">
            {loading && <p className="text-sm text-muted-foreground">Loading conflicts…</p>}

            {!loading && !error && files.length === 0 && (
              <p className="text-sm text-muted-foreground">No conflicting files.</p>
            )}

            {!loading && !error && selected && (
              <>
                <aside className="flex min-h-0 w-72 shrink-0 flex-col gap-2" aria-label="Files to resolve">
                  <div className="space-y-1.5">
                    <p className="text-sm font-medium">{progressText(resolvedCount, files.length)}</p>
                    <div
                      role="progressbar"
                      aria-label="Files resolved"
                      aria-valuemin={0}
                      aria-valuemax={files.length}
                      aria-valuenow={resolvedCount}
                      className="h-1.5 overflow-hidden rounded-full bg-muted"
                    >
                      <div
                        className="h-full rounded-full bg-[hsl(var(--success))] transition-[width]"
                        style={{ width: `${(resolvedCount / files.length) * 100}%` }}
                      />
                    </div>
                  </div>
                  <div className="flex items-center gap-1">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="h-8 px-2"
                      aria-label="Previous unresolved file"
                      title="Previous unresolved file"
                      disabled={!hasUnresolved}
                      onClick={() => {
                        const target = nextUnresolvedFile(orderedFiles, selected.path, -1);
                        if (target !== null) requestSelect(target);
                      }}
                    >
                      <ChevronUp className="h-4 w-4" aria-hidden="true" />
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="h-8 px-2"
                      aria-label="Next unresolved file"
                      title="Next unresolved file"
                      disabled={!hasUnresolved}
                      onClick={() => {
                        const target = nextUnresolvedFile(orderedFiles, selected.path, 1);
                        if (target !== null) requestSelect(target);
                      }}
                    >
                      <ChevronDown className="h-4 w-4" aria-hidden="true" />
                    </Button>
                    <span className="ml-1 text-xs text-muted-foreground">Unresolved file</span>
                    <span className="flex-1" />
                    <FileListViewToggle view={view} onChange={changeView} />
                  </div>
                  <div className="min-h-0 flex-1 overflow-hidden rounded-md border">
                    <FileList
                      entries={entries}
                      view={view}
                      label="Conflicting files"
                      activePath={selected.path}
                      onActivate={(entry) => requestSelect(entry.path)}
                      fillHeight
                      testId="conflict-file-list"
                    />
                  </div>
                </aside>

                <section aria-labelledby={headingId} className="flex min-h-0 min-w-0 flex-1 flex-col gap-3">
                  <header className="flex items-center gap-x-3 border-b pb-3">
                    <h3 id={headingId} className="min-w-0 truncate font-mono text-sm font-semibold" title={selected.path}>
                      {selected.path}
                    </h3>
                    {badge && (
                      <span className={`flex items-center gap-1 text-xs ${badge.className}`}>
                        <BadgeIcon className="h-3.5 w-3.5" aria-hidden="true" />
                        {badge.label}
                      </span>
                    )}
                    <div className="ml-auto flex shrink-0 gap-2">
                      {/* Both whole-file choices sit behind one compact menu, so the header keeps to
                          one row beside the path and the merge editor's per-conflict actions stay
                          the only ones spelled out. */}
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            title="Resolve the whole file with one side"
                            disabled={pending}
                          >
                            <FileStack className="mr-2 h-4 w-4" aria-hidden="true" />
                            Whole file
                            <ChevronDown className="ml-1 h-4 w-4" aria-hidden="true" />
                          </Button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end">
                          <DropdownMenuItem
                            title={`Resolve the whole file with ${sideLabels.ours} (the left side)`}
                            onSelect={() => startResolve(selected.path, 'ours')}
                          >
                            <ArrowRightToLine className="mr-2 h-4 w-4" aria-hidden="true" />
                            Use {sideLabels.oursShort} for the whole file
                          </DropdownMenuItem>
                          <DropdownMenuItem
                            title={`Resolve the whole file with ${sideLabels.theirs} (the right side)`}
                            onSelect={() => startResolve(selected.path, 'theirs')}
                          >
                            <ArrowLeftToLine className="mr-2 h-4 w-4" aria-hidden="true" />
                            Use {sideLabels.theirsShort} for the whole file
                          </DropdownMenuItem>
                        </DropdownMenuContent>
                      </DropdownMenu>
                      {!selected.isBinary && !showEditor && (
                        <Button type="button" size="sm" disabled={pending} onClick={() => setEditing(true)}>
                          <Columns3 className="mr-2 h-4 w-4" aria-hidden="true" />
                          Open merge editor
                        </Button>
                      )}
                    </div>
                  </header>

                  {pendingSwitch !== null && (
                    <div className="flex flex-wrap items-center gap-2 rounded-md border border-[hsl(var(--warning-border))] bg-[hsl(var(--warning-bg))] p-2 text-sm text-[hsl(var(--warning))]">
                      <span className="flex-1">Discard your unsaved merge of {selected.path}?</span>
                      <Button type="button" variant="outline" size="sm" onClick={() => setPendingSwitch(null)}>
                        Keep editing
                      </Button>
                      <Button type="button" size="sm" onClick={() => select(pendingSwitch)}>
                        Discard and open {pendingSwitch}
                      </Button>
                    </div>
                  )}

                  {showEditor ? (
                    <ConflictMergeEditor
                      key={selected.path}
                      projectId={projectId}
                      path={selected.path}
                      sideLabels={sideLabels}
                      onDirtyChange={setDirty}
                      onSave={(mergedContent) => runResolve(selected.path, 'merged', mergedContent)}
                      onCancel={() => {
                        setEditing(false);
                        setDirty(false);
                        setPendingSwitch(null);
                      }}
                    />
                  ) : (
                    <p className="text-sm text-muted-foreground">{fileGuidance(selected)}</p>
                  )}
                </section>
              </>
            )}
          </div>

          <div className="mt-4 shrink-0 space-y-3">
            <GitDialogError message={errorText} />
            <div className="flex justify-end gap-3">
              <Button type="button" variant="outline" onClick={undo} disabled={completing}>
                {completing ? 'Working…' : sideLabels.undoAction}
              </Button>
              <Button type="button" onClick={complete} disabled={completing || !allResolved}>
                {completing ? 'Working…' : sideLabels.completeAction}
              </Button>
            </div>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
