'use client';

/**
 * Shared presentation for a dry-run preview's commit list + changed-path summary — the content the
 * pull and push preview dialogs both render. Read-only and self-contained: it resolves each commit's
 * author itself (via `membersApi.list`, same as `HistoryPanel`) rather than asking its caller to.
 */
import { useEffect, useMemo, useState } from 'react';
import { GitCommitHorizontal } from 'lucide-react';
import { membersApi } from '@/lib/api/members';
import type { CommitDto } from '@asciidocollab/shared';
import { SCROLL_AREA_CLASS } from '@/components/ui/scroll-area';
import { cn } from '@/lib/utilities';
import { CHANGES_VIEW_STORAGE_KEY, FileListViewToggle, useRememberedFileListView } from './file-list';
import { FileListPane } from './file-list-pane';
import { CommitAuthor, CommitDate } from './commit-author';

/** The subset of a project member this list needs to resolve a commit's author. */
interface AuthorLookup {
  displayName: string;
  avatarKey: string | null;
}

/** One commit's row: short hash, message, author, and authored-at. Not interactive — previews only display. */
function CommitPreviewRow({
  commit,
  membersByUserId,
}: {
  commit: CommitDto;
  membersByUserId: Record<string, AuthorLookup>;
}) {
  return (
    <li className="border-b py-1 last:border-b-0">
      <div className="flex flex-col gap-1 px-2 py-1.5">
        <span className="flex items-center gap-2">
          <GitCommitHorizontal className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
          <span className="min-w-0 flex-1 truncate text-sm">{commit.message}</span>
        </span>
        <span className="flex items-center justify-between gap-2 pl-5">
          <CommitAuthor
            memberDisplayName={commit.authorUserId === undefined ? undefined : membersByUserId[commit.authorUserId]?.displayName}
            memberAvatarKey={commit.authorUserId === undefined ? null : membersByUserId[commit.authorUserId]?.avatarKey}
            authorName={commit.authorName}
          />
          <span className="flex shrink-0 items-center gap-2 text-xs text-muted-foreground">
            <span className="font-mono">{commit.hash.slice(0, 7)}</span>
            <CommitDate authoredAt={commit.authoredAt} />
          </span>
        </span>
      </div>
    </li>
  );
}

/** Props for {@link CommitPreviewList}. */
export interface CommitPreviewListProperties {
  /** The project the previewed commits belong to — used only to resolve author display names. */
  projectId: string;
  /** Whether this list is currently visible; author names are fetched only while true. */
  enabled: boolean;
  /** The previewed commits, newest first. */
  commits: CommitDto[];
  /** Every path those commits touch, for the compact changed-paths summary below the list. */
  changedPaths: string[];
}

/**
 * Renders a dry-run preview's commit list plus a compact changed-paths summary. Shared by the pull
 * and push preview dialogs so the commit-row markup exists in exactly one place. Its parts are laid
 * out by the dialog body itself (`body="fill"`), where the two lists share the height and each
 * scrolls on its own.
 */
export function CommitPreviewList({ projectId, enabled, commits, changedPaths }: CommitPreviewListProperties) {
  const [membersByUserId, setMembersByUserId] = useState<Record<string, AuthorLookup>>({});

  const [view, changeView] = useRememberedFileListView(CHANGES_VIEW_STORAGE_KEY, 'list');
  const entries = useMemo(() => changedPaths.map((path) => ({ path })), [changedPaths]);

  useEffect(() => {
    if (!enabled) return;
    let active = true;
    membersApi
      .list(projectId)
      .then((response) => {
        if (!active) return;
        const map: Record<string, AuthorLookup> = {};
        for (const member of response.data.members) {
          map[member.userId] = { displayName: member.displayName, avatarKey: member.avatarKey ?? null };
        }
        setMembersByUserId(map);
      })
      .catch(() => {
        // Author names are a display nicety only: a failed lookup just leaves every commit's
        // author falling back to the neutral placeholder, not an error for the whole preview.
      });
    return () => {
      active = false;
    };
  }, [enabled, projectId]);

  return (
    <>
      <ul
        aria-label="Commits"
        tabIndex={0}
        className={cn(
          SCROLL_AREA_CLASS,
          'max-h-48 overflow-y-auto rounded-md border focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
          // One and a half rows stay in view when space is short; a single commit is always whole.
          commits.length > 1 ? 'min-h-24' : 'shrink-0',
        )}
      >
        {commits.map((commit) => (
          <CommitPreviewRow key={commit.hash} commit={commit} membersByUserId={membersByUserId} />
        ))}
      </ul>
      <div className="-mb-2 flex shrink-0 items-center justify-between gap-2">
        <p className="text-sm font-medium">
          {changedPaths.length} changed path{changedPaths.length === 1 ? '' : 's'}
        </p>
        {changedPaths.length > 0 && <FileListViewToggle view={view} onChange={changeView} />}
      </div>
      {changedPaths.length > 0 && (
        <FileListPane entries={entries} view={view} label="Changed paths" testId="changed-paths-list" />
      )}
    </>
  );
}
