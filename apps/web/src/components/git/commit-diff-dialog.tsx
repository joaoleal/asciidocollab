'use client';

/**
 * A whole change in one view: every file a commit (or the uncommitted working tree) touched, in the
 * shared {@link FileList} on the left — a folder tree by default, or a flat list, with the project
 * tree's icons and each file's change kind, windowed so a commit touching thousands of files stays
 * fast — and the selected file's diff on the right, drawn by {@link ChangedFileDiff} side by side or
 * inline (both choices are remembered per browser).
 *
 * The commit's message is the title; its author (with the avatar they configured, when they are a
 * member), date and short hash share one line under it. The dialog takes nearly the whole viewport.
 *
 * The file list and each file's texts are separate reads: the list arrives first, and a file's two
 * texts are fetched only when it is selected. Opened with a `focus` — how a blame entry opens its commit — the dialog selects that file and reveals and marks
 * that line.
 */
import { useEffect, useMemo, useState } from 'react';
import { GitCommitHorizontal } from 'lucide-react';
import type { ChangedFileDto, PendingChangeType } from '@asciidocollab/shared';
import { AppDialog } from '@/components/ui/app-dialog';
import { Button } from '@/components/ui/button';
import { Tooltip } from '@/components/ui/tooltip';
import { ChangedFileDiff, describeDiffLoadFailure } from '@/components/git/changed-file-diff';
import { CommitAuthor, CommitDate } from '@/components/git/commit-author';
import type { DiffLineFocus } from '@/components/git/file-diff-editor';
import { FileList, FileListViewToggle, useRememberedFileListView } from '@/components/git/file-list';
import type { ChangeKind, FileListEntry } from '@/components/git/pending-changes-model';
import { listChangedFiles } from '@/lib/api/git';
import { membersApi } from '@/lib/api/members';
import { compareFilePaths } from '@/lib/file-name-order';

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

/** Where the changed-files pane's flat/tree choice is remembered, per browser. */
export const COMMIT_FILES_VIEW_STORAGE_KEY = 'asciidocollab.commitDiff.filesView';

/** A changed file as the file list shows it — keeping the file itself for opening its diff. */
interface ChangedFileEntry extends FileListEntry {
  /** The changed file the row stands for. */
  file: ChangedFileDto;
}

/** The changes list's kind for a wire change type (the list says "deleted" for a removal). */
function kindOf(status: PendingChangeType): ChangeKind {
  return status === 'removed' ? 'deleted' : status;
}

/** Repository-relative form of a tree or repository path. */
function relative(path: string): string {
  return path.replace(/^\/+/, '');
}

/** The commit's author, date and short hash, on the line under its message. */
function CommitFacts({ projectId, commit }: { projectId: string; commit: CommitSummary }) {
  const [authorMember, setAuthorMember] = useState<{ displayName: string; avatarKey: string | null } | null>(null);
  const { authorUserId } = commit;
  useEffect(() => {
    setAuthorMember(null);
    if (!authorUserId) return;
    let active = true;
    membersApi
      .list(projectId)
      .then((response) => {
        const member = response.data.members.find((candidate) => candidate.userId === authorUserId);
        if (active && member) setAuthorMember({ displayName: member.displayName, avatarKey: member.avatarKey ?? null });
      })
      .catch(() => {
        // The git author name stays; a member name is a nicety, not a reason to fail the view.
      });
    return () => {
      active = false;
    };
  }, [projectId, authorUserId]);
  return (
    <span data-testid="commit-diff-facts" className="flex flex-wrap items-center gap-3 text-xs">
      <CommitAuthor
        {...(authorMember === null ? {} : { memberDisplayName: authorMember.displayName })}
        memberAvatarKey={authorMember?.avatarKey ?? null}
        authorName={commit.authorName ?? ''}
      />
      <CommitDate authoredAt={commit.authoredAt} />
      <Tooltip content={commit.hash}>
        <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-foreground">{commit.hash.slice(0, 7)}</code>
      </Tooltip>
    </span>
  );
}

/** One opening of the dialog, for one change: the list, the selection and the diffs start fresh every time. */
function OpenCommitDiff({ projectId, onOpenChange, commit, focus }: Omit<CommitDiffDialogProperties, 'open'>) {
  const [files, setFiles] = useState<ChangedFileDto[] | null>(null);
  const [listError, setListError] = useState<string | null>(null);
  const [selectedPath, setSelectedPath] = useState<string | null>(null);
  const [filesView, setFilesView] = useRememberedFileListView(COMMIT_FILES_VIEW_STORAGE_KEY, 'tree');

  const hash = commit?.hash;
  const focusPath = focus ? relative(focus.path) : null;

  useEffect(() => {
    let active = true;
    setFiles(null);
    setListError(null);
    setSelectedPath(null);
    listChangedFiles(projectId, hash === undefined ? undefined : { commit: hash })
      .then((result) => {
        if (!active) return;
        setFiles(result.files);
        const focused = result.files.find((file) => file.path === focusPath);
        const firstShown = result.files.map((file) => file.path).toSorted(compareFilePaths)[0];
        setSelectedPath(focused?.path ?? firstShown ?? null);
      })
      .catch((error: unknown) => {
        if (active) setListError(describeDiffLoadFailure(error, "Couldn't load these changes."));
      });
    return () => {
      active = false;
    };
  }, [projectId, hash, focusPath]);

  const selectedFile = files?.find((file) => file.path === selectedPath) ?? null;
  const lineFocus = useMemo<DiffLineFocus | undefined>(() => {
    if (!focus || focus.lineNumber === undefined || selectedPath === null || selectedPath !== focusPath) {
      return undefined;
    }
    return { lineNumber: focus.lineNumber, ...(focus.lineText === undefined ? {} : { lineText: focus.lineText }) };
  }, [focus, focusPath, selectedPath]);
  const entries = useMemo<ChangedFileEntry[]>(
    () =>
      (files ?? []).map((file) => ({
        path: file.path,
        ...(file.oldPath === undefined ? {} : { previousPath: file.oldPath }),
        kind: kindOf(file.status),
        file,
      })),
    [files],
  );

  return (
    <AppDialog
      open
      onOpenChange={onOpenChange}
      icon={GitCommitHorizontal}
      title={commit ? commit.message.split('\n', 1)[0] : 'Uncommitted changes'}
      description={
        commit ? <CommitFacts projectId={projectId} commit={commit} /> : 'The files changed since the last commit.'
      }
      size="full"
      body="fill"
      dismissal="escape"
      error={listError}
      footer={
        <Button variant="outline" onClick={() => onOpenChange(false)}>
          Close
        </Button>
      }
    >
      <div className="flex min-h-0 flex-1 gap-4">
        <aside className="flex min-h-0 w-72 shrink-0 flex-col gap-2">
          <div className="flex shrink-0 items-center justify-between gap-2">
            <span className="text-sm">
              {files === null ? 'Changed files' : `${files.length} changed file${files.length === 1 ? '' : 's'}`}
            </span>
            <FileListViewToggle view={filesView} onChange={setFilesView} />
          </div>
          {files === null && listError === null && (
            <p className="text-sm text-muted-foreground">Loading changed files…</p>
          )}
          {files !== null && files.length === 0 && <p className="text-sm text-muted-foreground">No file changes.</p>}
          {files !== null && files.length > 0 && (
            <div className="min-h-0 flex-1 overflow-hidden rounded-md border">
              <FileList
                entries={entries}
                view={filesView}
                label="Changed files"
                activePath={selectedPath}
                onActivate={(entry) => setSelectedPath(entry.file.path)}
              />
            </div>
          )}
        </aside>
        {selectedFile && (
          <section aria-label="Changes in this file" className="min-h-0 min-w-0 flex-1 overflow-hidden rounded-md border">
            <ChangedFileDiff
              projectId={projectId}
              file={selectedFile}
              {...(hash === undefined ? {} : { commit: hash })}
              {...(lineFocus === undefined ? {} : { focus: lineFocus })}
            />
          </section>
        )}
      </div>
    </AppDialog>
  );
}

/**
 * Shows one commit's (or the working tree's) changed files and the selected file's diff. Fetches only
 * while open, and starts over whenever the commit changes.
 */
export function CommitDiffDialog({ open, ...properties }: CommitDiffDialogProperties) {
  if (!open) return null;
  return <OpenCommitDiff key={properties.commit?.hash ?? 'working-tree'} {...properties} />;
}
