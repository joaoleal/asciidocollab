'use client';

/**
 * Dialog for resolving the merge conflicts of a paused pull or branch switch. The conflicting files are listed in the
 * shared git file list (windowed, flat or as a folder tree, so hundreds of files stay navigable),
 * with how many are resolved and buttons that jump to the previous/next unresolved one. Beside the
 * list is the selected file: take one side for the whole file with one press (or the keys 1 and 2 from
 * the list), or (for a text file) open the three-way merge editor, which widens the dialog to nearly
 * the whole viewport while the list stays in reach. Complete is disabled until every file is resolved;
 * Undo returns to the state before the operation. Several files can
 * be half merged at once: opening another file keeps the editor of an unsaved merge alive, hidden, so
 * coming back finds it as it was. Anything that would throw work away — an unsaved
 * merge, or files already resolved — first says what is lost and asks. Every operation-specific word comes from `sideLabels`, so the component never branches
 * on the operation kind.
 *
 * Shaped like the other git dialogs (`PullDialog`, `BranchSwitchDialog`): Escape and outside clicks
 * never dismiss it, since a stray click losing track of which files are resolved would be worse than
 * a slightly stickier dialog; "Decide later" closes it on purpose and leaves the conflicts as they are. Anything refused is said once, in the error region above the
 * dialog's buttons (`GitDialogError`).
 */
import { useCallback, useEffect, useId, useMemo, useState } from 'react';
import {
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Circle,
  Columns3,
  FileDown,
  FilePen,
  GitMerge,
  TriangleAlert,
  Undo2,
} from 'lucide-react';
import { AppDialog } from '@/components/ui/app-dialog';
import { Button, IconButton } from '@/components/ui/button';
import { ConflictMergeEditor } from '@/components/git/conflict-merge-editor';
import {
  CONFLICTS_VIEW_STORAGE_KEY,
  FileList,
  FileListViewToggle,
  useRememberedFileListView,
} from '@/components/git/file-list';
import { listOrder, treeOrder, type FileListEntry } from '@/components/git/pending-changes-model';
import { ApiError } from '@/lib/api/transport';
import { LANDING_UNFINISHED_MESSAGE } from '@/lib/git/landing-unfinished';
import { DEFAULT_CONFLICT_SIDE_LABELS, type ConflictSideLabels } from '@/lib/git/conflict-side-labels';
import type { ConflictResolution, ConflictSummaryDto } from '@asciidocollab/shared';
import type { ConflictsMessage, MergedByHand } from '@/hooks/use-conflicts';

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
    case 'conflicts_reopened': {
      return `Files changed while the conflict was open, so the ${labels.operation} was not completed and nothing was lost. Check the files marked unresolved again: they show the current text.`;
    }
    case 'changes_not_settled': {
      return 'Recent edits are still being saved. Try again in a moment.';
    }
    case 'nothing_to_undo': {
      return `There is no paused ${labels.operation} to undo.`;
    }
    case 'landing_unfinished': {
      return LANDING_UNFINISHED_MESSAGE;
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
    case 'conflicts_reopened': {
      return 'This file changed after you opened it, so the merge was not saved. Copy what you need from it, then close and reopen the merge editor to see the current text.';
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

/** Something the user asked for that throws work away, held until they have confirmed the loss. */
type PendingLoss =
  | { kind: 'close-editor' }
  | { kind: 'take-side'; resolution: 'ours' | 'theirs' }
  | { kind: 'undo' };

/** The keys that take a side for the open file while the file list has the focus. */
const SIDE_KEYS: Readonly<Record<string, 'ours' | 'theirs'>> = { '1': 'ours', '2': 'theirs' };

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

/** Names the files holding an unsaved merge, or counts them once naming them all would not fit a line. */
function nameMerges(paths: readonly string[]): string {
  if (paths.length > 2) return `unsaved merges of ${paths.length} files`;
  return `unsaved ${paths.length === 1 ? 'merge' : 'merges'} of ${paths.join(' and ')}`;
}

/** What a pending loss costs, and the button that accepts it. */
function describeLoss(
  loss: PendingLoss,
  openFile: string,
  unsavedPaths: readonly string[],
  resolvedCount: number,
  labels: ConflictSideLabels,
): { question: string; action: string } {
  const merge = `your unsaved merge of ${openFile}`;
  switch (loss.kind) {
    case 'close-editor': {
      return { question: `Discard ${merge}?`, action: 'Discard the merge' };
    }
    case 'take-side': {
      const side = loss.resolution === 'ours' ? labels.oursShort : labels.theirsShort;
      return unsavedPaths.includes(openFile)
        ? { question: `Discard ${merge}?`, action: `Discard and use ${side}` }
        : { question: `${openFile} is already resolved. Replace that with ${side} for the whole file?`, action: `Replace with ${side}` };
    }
    case 'undo': {
      const decisions = resolvedCount === 1 ? 'how you resolved 1 file' : `how you resolved ${resolvedCount} files`;
      const lost = [...(resolvedCount > 0 ? [decisions] : []), ...(unsavedPaths.length > 0 ? [`your ${nameMerges(unsavedPaths)}`] : [])].join(' and ');
      return {
        question: `${labels.undoAction}? This throws away ${lost}. The project goes back to how it was before the ${labels.operation}.`,
        action: 'Throw it away and undo',
      };
    }
  }
}

/** Asks, above the files, before an action that throws the user's merge work away. */
function LossQuestion({
  loss,
  openFile,
  unsavedPaths,
  resolvedCount,
  labels,
  onKeep,
  onConfirm,
}: {
  loss: PendingLoss;
  openFile: string;
  unsavedPaths: readonly string[];
  resolvedCount: number;
  labels: ConflictSideLabels;
  onKeep: () => void;
  onConfirm: () => void;
}) {
  const { question, action } = describeLoss(loss, openFile, unsavedPaths, resolvedCount, labels);
  return (
    <div
      role="group"
      aria-label="Before you lose work"
      className="flex shrink-0 flex-wrap items-center gap-2 rounded-md border border-[hsl(var(--warning-border))] bg-[hsl(var(--warning-bg))] p-2 text-sm text-[hsl(var(--warning))]"
    >
      <TriangleAlert className="h-4 w-4 shrink-0" aria-hidden="true" />
      <span role="status" className="min-w-0 flex-1 break-words">
        {question}
      </span>
      <Button size="toolbar" variant="outline" onClick={onKeep}>
        {unsavedPaths.length > 0 ? 'Keep editing' : 'Keep it as it is'}
      </Button>
      <Button size="toolbar" variant="destructive" onClick={onConfirm}>
        {action}
      </Button>
    </div>
  );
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
   * @param merged - The merge made by hand; only meaningful for `'merged'`.
   */
  resolve: (path: string, resolution: ConflictResolution, merged?: MergedByHand) => Promise<void>;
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
  // The files whose merge editor holds unsaved work. Their editors stay mounted while another file is open.
  const [unsavedMerges, setUnsavedMerges] = useState<ReadonlySet<string>>(new Set());
  const [pendingLoss, setPendingLoss] = useState<PendingLoss | null>(null);
  const [resolvingPath, setResolvingPath] = useState<string | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);
  // The file just resolved: once the list reports it resolved, the panel moves on to the next one.
  const [advanceFrom, setAdvanceFrom] = useState<string | null>(null);

  const entries = useMemo<FileListEntry[]>(
    () =>
      files.map((file) => ({
        path: file.path,
        kind: file.resolved ? 'resolved' : 'conflicted',
        ...(unsavedMerges.has(file.path) ? { note: 'unsaved merge' } : {}),
      })),
    [files, unsavedMerges],
  );
  // The files in the order the list shows them, so "next" and "previous" walk what the user sees.
  const orderedFiles = useMemo(() => {
    const byPath = new Map(files.map((file) => [file.path, file]));
    const shown = view === 'list' ? listOrder(entries) : treeOrder(entries);
    return shown.flatMap((entry) => byPath.get(entry.path) ?? []);
  }, [view, files, entries]);
  const resolvedCount = useMemo(() => files.filter((file) => file.resolved).length, [files]);
  const selected =
    files.find((file) => file.path === selectedPath) ??
    orderedFiles.find((file) => !file.resolved) ??
    orderedFiles[0] ??
    null;
  const hasUnresolved = resolvedCount < files.length;
  const unsavedPaths = files.flatMap((file) => (unsavedMerges.has(file.path) ? [file.path] : []));
  const unsaved = selected !== null && unsavedMerges.has(selected.path);

  const markUnsaved = useCallback((path: string, isUnsaved: boolean) => {
    setUnsavedMerges((current) => {
      if (current.has(path) === isUnsaved) return current;
      const next = new Set(current);
      if (isUnsaved) next.add(path);
      else next.delete(path);
      return next;
    });
  }, []);

  /** Shows a file: in the merge editor when one is open already or was left unsaved, if it can have one. */
  const show = useCallback(
    (path: string) => {
      const target = files.find((file) => file.path === path);
      setSelectedPath(path);
      setEditing((current) => target !== undefined && !target.isBinary && (current || unsavedMerges.has(path)));
    },
    [files, unsavedMerges],
  );

  // The editors go away with the dialog, and whatever they held with them.
  useEffect(() => {
    if (open) return;
    setEditing(false);
    setUnsavedMerges(new Set());
    setPendingLoss(null);
  }, [open]);

  // Leaving the page would lose an unsaved merge, so the browser asks first.
  const holdsUnsavedMerge = open && unsavedPaths.length > 0;
  useEffect(() => {
    if (!holdsUnsavedMerge) return;
    const askFirst = (event: BeforeUnloadEvent) => event.preventDefault();
    globalThis.addEventListener('beforeunload', askFirst);
    return () => globalThis.removeEventListener('beforeunload', askFirst);
  }, [holdsUnsavedMerge]);

  // Changing the layout keeps the open file: only an unpicked default would follow the new order.
  const changeView = (next: typeof view) => {
    if (selected) setSelectedPath(selected.path);
    rememberView(next);
  };

  const requestSelect = (path: string) => {
    if (path === selected?.path) return;
    setPendingLoss(null);
    setFileError(null);
    show(path);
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
      return;
    }
    show(next);
  }, [advanceFrom, files, orderedFiles, selected?.path, show]);

  // Returns the underlying resolve promise so the merge editor's Save button can stay disabled until
  // the network call settles. A failure is surfaced in the error region and re-thrown, so the
  // awaiting caller sees the rejection rather than mistaking a failed resolve for a completed one.
  const runResolve = async (path: string, resolution: ConflictResolution, merged?: MergedByHand): Promise<void> => {
    setResolvingPath(path);
    setFileError(null);
    try {
      await resolve(path, resolution, merged);
      markUnsaved(path, false);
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

  const closeEditor = () => {
    setEditing(false);
    if (selected !== null) markUnsaved(selected.path, false);
    setPendingLoss(null);
  };

  const takeSide = (resolution: 'ours' | 'theirs') => {
    if (selected === null || resolvingPath !== null) return;
    // A resolved file may hold a merge made by hand, which one press must not replace either.
    if (unsaved || selected.resolved) setPendingLoss({ kind: 'take-side', resolution });
    else startResolve(selected.path, resolution);
  };

  const requestUndo = () => {
    if (unsavedPaths.length > 0 || resolvedCount > 0) setPendingLoss({ kind: 'undo' });
    else undo();
  };

  /** Goes through with what the user confirmed losing work for. */
  const confirmLoss = (loss: PendingLoss) => {
    setPendingLoss(null);
    switch (loss.kind) {
      case 'close-editor': {
        closeEditor();
        break;
      }
      case 'take-side': {
        if (selected !== null) startResolve(selected.path, loss.resolution);
        break;
      }
      case 'undo': {
        undo();
        break;
      }
    }
  };

  // 1 and 2 take a side for the OPEN file. The list's own cursor can stand on another row, and taking a
  // side for a file other than the one marked would be a nasty surprise: the key then opens that file first.
  const onListKeyDown = (event: React.KeyboardEvent<HTMLElement>) => {
    const side = SIDE_KEYS[event.key];
    if (side === undefined || event.altKey || event.ctrlKey || event.metaKey) return;
    const { target } = event;
    if (!(target instanceof Element) || target.getAttribute('role') !== 'tree') return;
    event.preventDefault();
    const row = document.querySelector<HTMLElement>(`[id="${target.getAttribute('aria-activedescendant') ?? ''}"]`);
    if (row !== null && row.getAttribute('aria-current') !== 'true') {
      if (!row.hasAttribute('aria-expanded')) row.click();
      return;
    }
    takeSide(side);
  };

  const errorText = fileError ?? (message?.tone === 'error' ? message.text : null) ?? (loading ? null : error);
  const badge = selected ? conflictBadgeStyle(selected.resolved) : null;
  const BadgeIcon = selected?.resolved ? CheckCircle2 : Circle;
  const pending = selected !== null && resolvingPath === selected.path;
  const showEditor = editing && selected !== null && !selected.isBinary;
  const whyNoNavigation = !hasUnresolved && 'Every file is resolved';
  const settleMerges = unsavedPaths.length > 0 && `Save or cancel your ${nameMerges(unsavedPaths)} first`;
  // Opened in the order of the list, not of use: an editor moved about the page would lose its place.
  const openEditors = files.filter((file) => unsavedMerges.has(file.path) || (showEditor && file.path === selected.path));
  const whyNotComplete = completing
    ? 'Already working on it'
    : (allResolved
      ? settleMerges
      : `Resolve every file first: ${files.length - resolvedCount} left`);

  return (
    <AppDialog
      open={open}
      onOpenChange={onOpenChange}
      icon={GitMerge}
      title="Resolve conflicts"
      // The instructions give their line to the panes while a merge is open; screen readers keep them.
      description={showEditor ? <span className="sr-only">{sideLabels.instructions}</span> : sideLabels.instructions}
      // A three-pane merge needs the room, so the dialog takes the whole window while one is open. The
      // file list and the merge panes scroll inside themselves, so the actions stay in view. Closed, it is
      // wide enough for the file's three actions to share one row whatever the operation calls them.
      size={showEditor ? 'full' : 'xl'}
      body={showEditor ? 'fill' : 'scroll'}
      error={errorText}
      footer={
        <>
          <Button
            variant="outline"
            tooltip="Closes this window. The conflicts stay, with every file resolved so far, until somebody completes or undoes"
            disabledReason={(completing && 'Already working on it') || settleMerges}
            onClick={() => {
              closeEditor();
              onOpenChange(false);
            }}
          >
            Decide later
          </Button>
          <Button
            variant="outline"
            icon={<Undo2 />}
            tooltip={`Give up on the ${sideLabels.operation} and put everything back as it was before it`}
            disabledReason={completing && 'Already working on it'}
            onClick={requestUndo}
          >
            {completing ? 'Working…' : sideLabels.undoAction}
          </Button>
          <Button
            disabledReason={whyNotComplete}
            onClick={() => {
              // An editor left open would go on showing this file's present versions, which a refusal replaces.
              closeEditor();
              complete();
            }}
          >
            {completing ? 'Working…' : sideLabels.completeAction}
          </Button>
        </>
      }
    >
      {message && message.tone !== 'error' && (
        <p role="status" className="shrink-0 rounded-md bg-muted p-2 text-sm text-muted-foreground">
          {message.text}
        </p>
      )}

      {pendingLoss !== null && selected !== null && (
        <LossQuestion
          loss={pendingLoss}
          openFile={selected.path}
          unsavedPaths={pendingLoss.kind === 'undo' ? unsavedPaths : unsavedPaths.filter((path) => path === selected.path)}
          resolvedCount={resolvedCount}
          labels={sideLabels}
          onKeep={() => setPendingLoss(null)}
          onConfirm={() => confirmLoss(pendingLoss)}
        />
      )}

      <div className={`flex min-h-0 gap-4 ${showEditor ? 'flex-1' : 'h-[min(26rem,60dvh)] shrink-0'}`}>
        {loading && <p className="text-sm text-muted-foreground">Loading conflicts…</p>}

        {!loading && !error && files.length === 0 && (
          <p className="text-sm text-muted-foreground">No conflicting files.</p>
        )}

        {/* A list that could not be re-read keeps the last one on screen: an unsaved merge may be open in it. */}
        {!loading && selected && (
          <>
            <aside
              className="flex min-h-0 w-72 shrink-0 flex-col gap-2"
              aria-label="Files to resolve"
              onKeyDown={onListKeyDown}
            >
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
                <IconButton
                  size="compact"
                  variant="outline"
                  label="Previous unresolved file"
                  icon={<ChevronUp />}
                  disabledReason={whyNoNavigation}
                  onClick={() => {
                    const target = nextUnresolvedFile(orderedFiles, selected.path, -1);
                    if (target !== null) requestSelect(target);
                  }}
                />
                <IconButton
                  size="compact"
                  variant="outline"
                  label="Next unresolved file"
                  icon={<ChevronDown />}
                  disabledReason={whyNoNavigation}
                  onClick={() => {
                    const target = nextUnresolvedFile(orderedFiles, selected.path, 1);
                    if (target !== null) requestSelect(target);
                  }}
                />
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
                  testId="conflict-file-list"
                />
              </div>
            </aside>

            <section aria-labelledby={headingId} className="flex min-h-0 min-w-0 flex-1 flex-col gap-2">
              <header className="shrink-0 space-y-2 border-b pb-2">
                {/* The path has the row to itself and wraps: it says which file every choice is about. */}
                <div className="flex items-start gap-3">
                  <h3 id={headingId} className="min-w-0 flex-1 break-all font-mono text-sm font-semibold">
                    {selected.path}
                  </h3>
                  {badge && (
                    <span className={`flex shrink-0 items-center gap-1 text-xs leading-5 ${badge.className}`}>
                      <BadgeIcon className="h-3.5 w-3.5" aria-hidden="true" />
                      {badge.label}
                    </span>
                  )}
                </div>
                {/* Worded and drawn unlike the merge editor's own row, which acts on one conflict: a press
                    here replaces everything in the file. */}
                <div role="group" aria-label="Whole file" className="flex flex-wrap items-center gap-2">
                  <span aria-hidden="true" className="text-sm text-muted-foreground">
                    Whole file:
                  </span>
                  <Button
                    size="toolbar"
                    variant="outline"
                    icon={sideLabels.ownSide === 'ours' ? <FilePen /> : <FileDown />}
                    tooltip={`Resolve the whole file with ${sideLabels.ours}.\nFrom the file list, press 1.`}
                    disabledReason={pending && 'This file is being saved'}
                    onClick={() => takeSide('ours')}
                  >
                    {sideLabels.allOurs}
                  </Button>
                  <Button
                    size="toolbar"
                    variant="outline"
                    icon={sideLabels.ownSide === 'theirs' ? <FilePen /> : <FileDown />}
                    tooltip={`Resolve the whole file with ${sideLabels.theirs}.\nFrom the file list, press 2.`}
                    disabledReason={pending && 'This file is being saved'}
                    onClick={() => takeSide('theirs')}
                  >
                    {sideLabels.allTheirs}
                  </Button>
                  {!selected.isBinary && !showEditor && (
                    <Button
                      size="toolbar"
                      icon={<Columns3 />}
                      tooltip="Settle this file conflict by conflict, with both versions side by side"
                      disabledReason={pending && 'This file is being saved'}
                      onClick={() => setEditing(true)}
                    >
                      Open merge editor
                    </Button>
                  )}
                </div>
              </header>

              {openEditors.map(({ path }) => (
                <div
                  key={path}
                  className={showEditor && path === selected.path ? 'flex min-h-0 flex-1 flex-col' : 'hidden'}
                >
                  <ConflictMergeEditor
                    projectId={projectId}
                    path={path}
                    sideLabels={sideLabels}
                    onDirtyChange={(isUnsaved) => markUnsaved(path, isUnsaved)}
                    onSave={(content, stagesVersion) => runResolve(path, 'merged', { content, stagesVersion })}
                    onCancel={() => {
                      if (unsaved) setPendingLoss({ kind: 'close-editor' });
                      else closeEditor();
                    }}
                  />
                </div>
              ))}
              {!showEditor && <p className="text-sm text-muted-foreground">{fileGuidance(selected)}</p>}
            </section>
          </>
        )}
      </div>
    </AppDialog>
  );
}
