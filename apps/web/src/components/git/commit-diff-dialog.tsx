'use client';

/**
 * A whole change in one view: every file a commit (or the uncommitted working tree) touched, listed
 * on the left with its change kind, and the selected file's diff on the right, drawn by
 * {@link FileDiffEditor} side by side or inline (the choice is remembered per browser).
 *
 * The commit's author, date, short hash and message share a single compact header row, and the
 * dialog takes nearly the whole viewport — a diff needs width far more than it needs chrome.
 *
 * The file list and each file's texts are separate reads: the list arrives first, and a file's two
 * texts are fetched only when it is selected (and kept, so going back to it is instant). Opened with
 * a `focus` — how a blame entry opens its commit — the dialog selects that file and reveals and marks
 * that line.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { Columns2, GitCommitHorizontal, Rows2, X } from 'lucide-react';
import type { ChangedFileDto, FileDiffDto, PendingChangeType } from '@asciidocollab/shared';
import { Button } from '@/components/ui/button';
import { FileIcon } from '@/components/file-tree/file-icon';
import { FileDiffEditor, type DiffLineFocus } from '@/components/git/file-diff-editor';
import { CHANGE_KIND_STYLES, type ChangeKind } from '@/components/git/pending-changes-model';
import { getFileDiff, listChangedFiles } from '@/lib/api/git';
import { membersApi } from '@/lib/api/members';
import { ApiError } from '@/lib/api/transport';
import { formatBlameDate } from '@/lib/codemirror/blame-gutter';
import { useDiffViewMode } from '@/hooks/use-diff-view-mode';

/** What the header says about the commit being shown. */
export interface CommitSummary {
  /** The commit's full hash. */
  hash: string;
  /** The commit message (its first line is the header's title). */
  message: string;
  /** ISO 8601 authoring time. */
  authoredAt: string;
  /** The author name git recorded, when known. */
  authorName?: string;
  /** The author's platform user id, when the commit maps to one — resolved to their display name. */
  authorUserId?: string;
}

/** The file — and optionally the line in it — to open the dialog on. */
export interface CommitDiffFocus {
  /** The file's path, in tree (`/a.adoc`) or repository-relative form. */
  path: string;
  /** The 1-based line to reveal and mark in the file's new side; omitted to only select the file. */
  lineNumber?: number;
  /** The line's exact text, when known (see {@link DiffLineFocus}). */
  lineText?: string;
}

/** Props for {@link CommitDiffDialog}. */
export interface CommitDiffDialogProperties {
  /** The project whose repository the change belongs to. */
  projectId: string;
  /** Whether the dialog is shown. */
  open: boolean;
  /**
   * Called when the dialog asks to open or close.
   *
   * @param open - The visibility being requested.
   */
  onOpenChange: (open: boolean) => void;
  /** The commit to show. Omitted (or null) for the uncommitted working tree. */
  commit?: CommitSummary | null;
  /** The file and line to open on, if any. */
  focus?: CommitDiffFocus | null;
}

/** Shown in the header when the author is unknown. */
const UNKNOWN_AUTHOR_LABEL = 'Unknown author';

/**
 * Turns a refused load into the sentence shown in its place, keyed by the backend's typed error code.
 *
 * @param caught - What the load rejected with.
 * @param fallback - The sentence for anything not more specifically described.
 * @returns The sentence to show.
 */
export function describeDiffLoadFailure(caught: unknown, fallback: string): string {
  if (!(caught instanceof ApiError)) return fallback;
  if (caught.code === 'repository_not_connected') return 'This project has no connected Git repository.';
  if (caught.code === 'git_command_failed') {
    return "Couldn't read this file's versions from the repository — the commit may no longer exist.";
  }
  return fallback;
}

/** The changes list's kind for a wire change type (the list says "deleted" for a removal). */
function kindOf(status: PendingChangeType): ChangeKind {
  return status === 'removed' ? 'deleted' : status;
}

/** Splits a path into its folder (with trailing slash) and file name, for a two-tone list row. */
function splitPath(path: string): { folder: string; name: string } {
  const slash = path.lastIndexOf('/');
  return { folder: path.slice(0, slash + 1), name: path.slice(slash + 1) };
}

/** One row of the changed-files list. */
function ChangedFileRow({
  file,
  selected,
  onSelect,
}: {
  file: ChangedFileDto;
  selected: boolean;
  onSelect: (path: string) => void;
}) {
  const style = CHANGE_KIND_STYLES[kindOf(file.status)];
  const { folder, name } = splitPath(file.path);
  return (
    <li>
      <button
        type="button"
        aria-current={selected ? 'true' : undefined}
        onClick={() => onSelect(file.path)}
        title={file.oldPath ? `${file.oldPath} → ${file.path}` : file.path}
        className={`flex w-full items-center gap-1.5 rounded px-2 py-1 text-left text-sm transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${selected ? 'bg-accent' : ''}`}
      >
        <span aria-label={style.label} title={style.label} className={`w-3 shrink-0 font-mono text-xs font-semibold ${style.className}`}>
          {style.letter}
        </span>
        <FileIcon name={name} />
        <span className={`min-w-0 flex-1 truncate ${file.status === 'removed' ? 'line-through' : ''}`}>
          <span className={style.className}>{name}</span>
          {folder && <span className="ml-1.5 text-xs text-muted-foreground">{folder}</span>}
        </span>
      </button>
    </li>
  );
}

/** Repository-relative form of a tree or repository path. */
function relative(path: string): string {
  return path.replace(/^\/+/, '');
}

/**
 * Shows one commit's (or the working tree's) changed files and the selected file's diff. Fetches only
 * while open, and starts over whenever the commit changes.
 */
export function CommitDiffDialog({ projectId, open, onOpenChange, commit, focus }: CommitDiffDialogProperties) {
  const [mode, setMode] = useDiffViewMode();
  const [files, setFiles] = useState<ChangedFileDto[] | null>(null);
  const [listError, setListError] = useState<string | null>(null);
  const [selectedPath, setSelectedPath] = useState<string | null>(null);
  const [diffs, setDiffs] = useState<ReadonlyMap<string, FileDiffDto>>(new Map());
  const [diffError, setDiffError] = useState<string | null>(null);
  const [authorDisplayName, setAuthorDisplayName] = useState<string | null>(null);
  const loadingPaths = useRef(new Set<string>());

  const hash = commit?.hash;
  const focusPath = focus ? relative(focus.path) : null;

  useEffect(() => {
    if (!open) return;
    let active = true;
    setFiles(null);
    setListError(null);
    setSelectedPath(null);
    setDiffs(new Map());
    setDiffError(null);
    loadingPaths.current = new Set();
    listChangedFiles(projectId, hash === undefined ? undefined : { commit: hash })
      .then((result) => {
        if (!active) return;
        setFiles(result.files);
        const focused = result.files.find((file) => file.path === focusPath);
        setSelectedPath(focused?.path ?? result.files[0]?.path ?? null);
      })
      .catch((error: unknown) => {
        if (active) setListError(describeDiffLoadFailure(error, "Couldn't load these changes."));
      });
    return () => {
      active = false;
    };
  }, [open, projectId, hash, focusPath]);

  const authorUserId = commit?.authorUserId;
  useEffect(() => {
    setAuthorDisplayName(null);
    if (!open || !authorUserId) return;
    let active = true;
    membersApi
      .list(projectId)
      .then((response) => {
        const member = response.data.members.find((candidate) => candidate.userId === authorUserId);
        if (active && member) setAuthorDisplayName(member.displayName);
      })
      .catch(() => {
        // The git author name stays; a member name is a nicety, not a reason to fail the view.
      });
    return () => {
      active = false;
    };
  }, [open, projectId, authorUserId]);

  const selectedFile = files?.find((file) => file.path === selectedPath) ?? null;
  const selectedDiff = selectedPath === null ? undefined : diffs.get(selectedPath);

  useEffect(() => {
    if (!open || !selectedFile || diffs.has(selectedFile.path) || loadingPaths.current.has(selectedFile.path)) return;
    const path = selectedFile.path;
    let active = true;
    loadingPaths.current.add(path);
    setDiffError(null);
    getFileDiff(projectId, {
      path,
      ...(selectedFile.oldPath === undefined ? {} : { oldPath: selectedFile.oldPath }),
      ...(hash === undefined ? {} : { commit: hash }),
    })
      .then((diff) => {
        if (active) setDiffs((previous) => new Map(previous).set(path, diff));
      })
      .catch((error: unknown) => {
        if (active) setDiffError(describeDiffLoadFailure(error, "Couldn't load this file's diff."));
      })
      .finally(() => {
        loadingPaths.current.delete(path);
      });
    return () => {
      active = false;
      loadingPaths.current.delete(path);
    };
  }, [open, projectId, hash, selectedFile, diffs]);

  const lineFocus = useMemo<DiffLineFocus | undefined>(() => {
    if (!focus || focus.lineNumber === undefined || selectedPath === null || selectedPath !== focusPath) {
      return undefined;
    }
    return { lineNumber: focus.lineNumber, ...(focus.lineText === undefined ? {} : { lineText: focus.lineText }) };
  }, [focus, focusPath, selectedPath]);

  const title = commit ? commit.message.split('\n', 1)[0] : 'Uncommitted changes';
  const author = authorDisplayName ?? (commit?.authorName?.trim() || UNKNOWN_AUTHOR_LABEL);

  const selectFile = (path: string) => {
    setDiffError(null);
    setSelectedPath(path);
  };

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/50" />
        <Dialog.Content
          className="fixed left-1/2 top-1/2 z-50 flex h-[90vh] w-[96vw] max-w-[1800px] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-lg bg-background shadow-lg"
          onPointerDownOutside={(event) => event.preventDefault()}
        >
          <div data-testid="commit-diff-header" className="flex min-w-0 items-center gap-3 border-b px-4 py-2">
            <GitCommitHorizontal className="h-4 w-4 shrink-0 text-primary" aria-hidden="true" />
            <Dialog.Title className="min-w-0 flex-1 truncate text-sm font-semibold" title={commit?.message}>
              {title}
            </Dialog.Title>
            {commit && (
              <span className="flex shrink-0 items-center gap-3 text-xs text-muted-foreground">
                <span className="max-w-[14rem] truncate">{author}</span>
                <time dateTime={commit.authoredAt} title={new Date(commit.authoredAt).toLocaleString()}>
                  {formatBlameDate(commit.authoredAt)}
                </time>
                <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-foreground" title={commit.hash}>
                  {commit.hash.slice(0, 7)}
                </code>
              </span>
            )}
            <div role="group" aria-label="Diff layout" className="flex shrink-0 rounded-md border p-0.5">
              <Button
                type="button"
                variant={mode === 'split' ? 'secondary' : 'ghost'}
                size="sm"
                className="h-7 gap-1 px-2 text-xs"
                aria-pressed={mode === 'split'}
                onClick={() => setMode('split')}
              >
                <Columns2 className="h-3.5 w-3.5" aria-hidden="true" />
                Side by side
              </Button>
              <Button
                type="button"
                variant={mode === 'unified' ? 'secondary' : 'ghost'}
                size="sm"
                className="h-7 gap-1 px-2 text-xs"
                aria-pressed={mode === 'unified'}
                onClick={() => setMode('unified')}
              >
                <Rows2 className="h-3.5 w-3.5" aria-hidden="true" />
                Inline
              </Button>
            </div>
            <Dialog.Close asChild>
              <Button type="button" variant="ghost" size="sm" className="h-7 w-7 shrink-0 p-0" aria-label="Close">
                <X className="h-4 w-4" aria-hidden="true" />
              </Button>
            </Dialog.Close>
          </div>
          <Dialog.Description className="sr-only">
            {commit ? `The files changed by commit ${commit.hash.slice(0, 7)}.` : 'The files changed since the last commit.'}
          </Dialog.Description>

          <div className="flex min-h-0 flex-1">
            <aside className="w-72 shrink-0 overflow-y-auto border-r p-2">
              {files === null && listError === null && (
                <p className="px-2 text-sm text-muted-foreground">Loading changed files…</p>
              )}
              {listError !== null && (
                <div role="alert" className="rounded-md bg-destructive/10 p-2 text-sm text-destructive">
                  {listError}
                </div>
              )}
              {files !== null && files.length === 0 && (
                <p className="px-2 text-sm text-muted-foreground">No file changes.</p>
              )}
              {files !== null && files.length > 0 && (
                <ul aria-label="Changed files" className="space-y-0.5">
                  {files.map((file) => (
                    <ChangedFileRow
                      key={file.path}
                      file={file}
                      selected={file.path === selectedPath}
                      onSelect={selectFile}
                    />
                  ))}
                </ul>
              )}
            </aside>

            <section className="flex min-w-0 flex-1 flex-col">
              {selectedFile && (
                <div className="flex min-w-0 items-center gap-2 border-b px-3 py-1.5 text-xs">
                  <span className="truncate font-mono">{selectedFile.path}</span>
                  {selectedFile.oldPath && (
                    <span className="shrink-0 text-muted-foreground">renamed from {selectedFile.oldPath}</span>
                  )}
                </div>
              )}
              <div className="min-h-0 flex-1">
                {selectedFile && diffError !== null && (
                  <div role="alert" className="m-3 rounded-md bg-destructive/10 p-2 text-sm text-destructive">
                    {diffError}
                  </div>
                )}
                {selectedFile && diffError === null && !selectedDiff && (
                  <p className="p-3 text-sm text-muted-foreground">Loading diff…</p>
                )}
                {selectedDiff && <FileDiffEditor diff={selectedDiff} mode={mode} focus={lineFocus} />}
              </div>
            </section>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
