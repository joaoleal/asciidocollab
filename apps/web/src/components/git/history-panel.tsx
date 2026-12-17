'use client';

/**
 * Commit-history panel: a virtualised, infinitely scrolling list of the connected repository's
 * commits, most recent first, each showing its short hash, message, author, and when it was
 * authored. Read-only — this renders no diff or blame content itself. Shaped like `ConflictPanel`:
 * Escape and outside clicks never dismiss it, so browsing the list is never interrupted by a stray
 * click; only the explicit Close button does.
 *
 * Built for repositories with very long histories: only the rows inside the scroll viewport (plus a
 * small overscan) are mounted, whatever has been loaded, and the next page is requested as the
 * viewport nears the end of what is loaded. The list keeps keyboard focus on itself and tracks the
 * active row with `aria-activedescendant`, so arrowing past the mounted rows never loses focus to a
 * row that has just been unmounted.
 */
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { GitCommitHorizontal, History, Search } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useGitHistory } from '@/hooks/use-git-history';
import { useScrollOffset } from '@/hooks/use-windowed-rows';
import { membersApi } from '@/lib/api/members';
import type { CommitDto } from '@asciidocollab/shared';
import { CommitAuthor, CommitDate } from './commit-author';

/** Height of one commit row, in CSS pixels. Fixed, so a row's offset is `index * COMMIT_ROW_HEIGHT`. */
export const COMMIT_ROW_HEIGHT = 60;

/** Rows mounted beyond each edge of the viewport, so a fast scroll never shows a blank strip. */
export const COMMIT_ROW_OVERSCAN = 6;

/** Viewport height assumed until the list has been measured (and wherever layout reports none). */
const FALLBACK_VIEWPORT_HEIGHT = 480;

/** The next page is requested once the viewport comes within this many rows of the loaded end. */
const LOAD_MORE_THRESHOLD_ROWS = 15;

/** How long typing in the filter box must pause before the list restarts with the new filter. */
const FILTER_DEBOUNCE_MS = 300;

/** Which commit field the filter box narrows by. */
type FilterField = 'message' | 'author';

/** The subset of a project member this panel needs to resolve a commit's author. */
interface AuthorLookup {
  displayName: string;
  avatarKey: string | null;
}

/**
 * The index range of rows to mount for a scroll position: those intersecting the viewport, widened
 * by {@link COMMIT_ROW_OVERSCAN} on each side and clamped to the list.
 *
 * @param scrollTop - The list's current scroll offset, in pixels.
 * @param viewportHeight - The list viewport's height, in pixels.
 * @param count - How many rows the list holds.
 * @returns The first index to mount and the index one past the last.
 */
export function visibleRowRange(scrollTop: number, viewportHeight: number, count: number): { start: number; end: number } {
  const first = Math.floor(scrollTop / COMMIT_ROW_HEIGHT);
  const last = Math.ceil((scrollTop + viewportHeight) / COMMIT_ROW_HEIGHT);
  return {
    start: Math.max(0, first - COMMIT_ROW_OVERSCAN),
    end: Math.min(count, last + COMMIT_ROW_OVERSCAN),
  };
}

/** The DOM id of a commit's row, referenced by the list's `aria-activedescendant`. */
function rowId(listId: string, index: number): string {
  return `${listId}-row-${index}`;
}

/** One commit's row, absolutely positioned at its index: short hash, message, author, and authored-at. */
function CommitRow({
  id,
  index,
  setSize,
  commit,
  active,
  selected,
  membersByUserId,
  onActivate,
}: {
  id: string;
  index: number;
  setSize: number;
  commit: CommitDto;
  active: boolean;
  selected: boolean;
  membersByUserId: Record<string, AuthorLookup>;
  onActivate: (index: number) => void;
}) {
  return (
    <div
      id={id}
      role="option"
      aria-selected={selected}
      aria-posinset={index + 1}
      aria-setsize={setSize}
      onClick={() => onActivate(index)}
      style={{ top: index * COMMIT_ROW_HEIGHT, height: COMMIT_ROW_HEIGHT }}
      className={`absolute inset-x-0 flex cursor-pointer flex-col justify-center gap-1 border-b px-2 transition-colors hover:bg-accent ${
        active ? 'bg-accent ring-2 ring-inset ring-ring' : ''
      } ${selected ? 'border-l-2 border-l-primary' : ''}`}
    >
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
  );
}

/** Props for {@link HistoryPanel}. */
export interface HistoryPanelProperties {
  /** The project whose connected repository's history is being viewed. */
  projectId: string;
  /** Whether the panel is currently shown. */
  open: boolean;
  /**
   * Called whenever the panel asks to open or close.
   *
   * @param open - The visibility being requested.
   */
  onOpenChange: (open: boolean) => void;
  /** Project-relative path to scope the history to a single file's commits. Omitted for the whole repository. */
  path?: string;
  /** Commits per page. Omitted to use the server's default. */
  limit?: number;
  /**
   * Called when a commit row is activated (click, Enter or Space). This is the seam a diff-view
   * companion component uses: pass a handler here that opens that commit's diff. Left undefined,
   * rows still take selection but open nothing — this panel never renders diff or blame content
   * itself.
   *
   * @param commit - The activated commit.
   */
  onSelectCommit?: (commit: CommitDto) => void;
}

/**
 * Lists the project's connected repository's commit history, one page at a time. Loading, empty
 * ("No commits yet"), and error states are rendered the same way the other git dialogs render
 * theirs; a failed further page shows an inline retry row at the end of the list instead. Author
 * identity is resolved by looking up `CommitDto.authorUserId` against the project's membership — no
 * new user-fetch endpoint is added.
 */
export function HistoryPanel({ projectId, open, onOpenChange, path, limit, onSelectCommit }: HistoryPanelProperties) {
  const [filterField, setFilterField] = useState<FilterField>('message');
  const [filterText, setFilterText] = useState('');
  const [appliedFilter, setAppliedFilter] = useState('');

  useEffect(() => {
    const timer = setTimeout(() => setAppliedFilter(filterText.trim()), FILTER_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [filterText]);

  const { commits, connected, loading, error, hasMore, loadingMore, loadMoreError, loadMore } = useGitHistory(
    projectId,
    {
      path,
      limit,
      ...(filterField === 'message' ? { message: appliedFilter } : { author: appliedFilter }),
      enabled: open,
    },
  );
  const [membersByUserId, setMembersByUserId] = useState<Record<string, AuthorLookup>>({});

  const listId = useId();
  const viewportReference = useRef<HTMLDivElement | null>(null);
  const [viewportHeight, setViewportHeight] = useState(FALLBACK_VIEWPORT_HEIGHT);
  // Renders a scroll's new window in the scroll's own frame, so a big jump never paints empty.
  const { scrollTop, setScrollTop, onScroll } = useScrollOffset();
  const [activeIndex, setActiveIndex] = useState(0);
  const [selectedHash, setSelectedHash] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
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
        // author falling back to the neutral placeholder, not an error for the whole panel.
      });
    return () => {
      active = false;
    };
  }, [open, projectId]);

  // A restarted list (new filter, scope or refetch) starts again at the top.
  useEffect(() => {
    if (!loading) return;
    setActiveIndex(0);
    setScrollTop(0);
    if (viewportReference.current) viewportReference.current.scrollTop = 0;
  }, [loading]);

  const showList = !loading && !error && commits.length > 0;

  // Measures the viewport once it is mounted, and again whenever it is resized. Layout-less
  // environments report 0, which keeps the fallback.
  useLayoutEffect(() => {
    const viewport = viewportReference.current;
    if (!showList || !viewport) return;
    const measure = () => {
      if (viewport.clientHeight > 0) setViewportHeight(viewport.clientHeight);
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(viewport);
    return () => observer.disconnect();
  }, [showList]);

  const { start, end } = visibleRowRange(scrollTop, viewportHeight, commits.length);

  // Requests the next page as the viewport nears the loaded end. A failed page waits for an
  // explicit retry rather than re-requesting on every scroll event.
  useEffect(() => {
    if (!showList || !hasMore || loadingMore || loadMoreError) return;
    if (end >= commits.length - LOAD_MORE_THRESHOLD_ROWS) void loadMore();
  }, [showList, hasMore, loadingMore, loadMoreError, end, commits.length, loadMore]);

  const activate = useCallback(
    (index: number) => {
      const commit = commits[index];
      if (!commit) return;
      setActiveIndex(index);
      setSelectedHash(commit.hash);
      onSelectCommit?.(commit);
    },
    [commits, onSelectCommit],
  );

  /** Moves the active row and scrolls just enough to keep it in view. */
  const moveActive = useCallback(
    (index: number) => {
      const target = Math.max(0, Math.min(commits.length - 1, index));
      setActiveIndex(target);
      const viewport = viewportReference.current;
      if (!viewport) return;
      const rowTop = target * COMMIT_ROW_HEIGHT;
      let next = viewport.scrollTop;
      if (rowTop < next) next = rowTop;
      else if (rowTop + COMMIT_ROW_HEIGHT > next + viewportHeight) next = rowTop + COMMIT_ROW_HEIGHT - viewportHeight;
      if (next !== viewport.scrollTop) {
        viewport.scrollTop = next;
        setScrollTop(next);
      }
    },
    [commits.length, viewportHeight],
  );

  const pageRows = Math.max(1, Math.floor(viewportHeight / COMMIT_ROW_HEIGHT) - 1);

  const handleListKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const moves: Record<string, number> = {
      ArrowDown: activeIndex + 1,
      ArrowUp: activeIndex - 1,
      PageDown: activeIndex + pageRows,
      PageUp: activeIndex - pageRows,
      Home: 0,
      End: commits.length - 1,
    };
    if (event.key in moves) {
      event.preventDefault();
      moveActive(moves[event.key]);
    } else if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      activate(activeIndex);
    }
  };

  const filtering = appliedFilter.length > 0;

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 bg-black/50 z-50" />
        <Dialog.Content
          className="fixed left-1/2 top-1/2 z-50 flex max-h-[85vh] w-full max-w-2xl -translate-x-1/2 -translate-y-1/2 flex-col rounded-lg bg-background p-6 shadow-lg"
          onPointerDownOutside={(event) => event.preventDefault()}
          onEscapeKeyDown={(event) => event.preventDefault()}
        >
          <Dialog.Title className="flex items-center gap-2 text-lg font-semibold">
            <History className="h-5 w-5 text-primary" aria-hidden="true" />
            Commit history
          </Dialog.Title>
          <Dialog.Description className="mt-2 text-sm text-muted-foreground">
            {path ? `Commits touching ${path}, most recent first.` : "The repository's commits, most recent first."}
          </Dialog.Description>

          <div className="mt-4 flex items-center gap-2">
            <select
              aria-label="Filter by"
              value={filterField}
              onChange={(event) => setFilterField(event.target.value === 'author' ? 'author' : 'message')}
              className="h-9 rounded-md border border-input bg-background px-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <option value="message">Message</option>
              <option value="author">Author</option>
            </select>
            <div className="relative flex-1">
              <Search className="pointer-events-none absolute left-2 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
              <input
                type="search"
                aria-label="Filter commits"
                placeholder={filterField === 'message' ? 'Filter by message…' : 'Filter by author name or email…'}
                value={filterText}
                maxLength={200}
                onChange={(event) => setFilterText(event.target.value)}
                className="h-9 w-full rounded-md border border-input bg-background pl-8 pr-2 text-sm placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              />
            </div>
          </div>

          <div className="mt-4 flex min-h-0 flex-1 flex-col gap-4">
            {loading && <p className="text-sm text-muted-foreground">Loading commit history…</p>}

            {!loading && error && (
              <div role="alert" className="rounded-md bg-destructive/10 p-2 text-sm text-destructive">
                {error}
              </div>
            )}

            {!loading && !error && connected && commits.length === 0 && (
              <p className="text-sm text-muted-foreground">{filtering ? 'No commits match this filter.' : 'No commits yet.'}</p>
            )}

            {!loading && !error && !connected && (
              <p className="text-sm text-muted-foreground">This project has no connected repository.</p>
            )}

            {showList && (
              <div
                ref={viewportReference}
                data-testid="commit-history-viewport"
                onScroll={onScroll}
                className="h-[60vh] min-h-0 overflow-y-auto rounded-md border"
              >
                <div
                  id={listId}
                  role="listbox"
                  aria-label="Commits"
                  tabIndex={0}
                  aria-activedescendant={rowId(listId, activeIndex)}
                  onKeyDown={handleListKeyDown}
                  className="relative focus-visible:outline-none"
                  style={{ height: commits.length * COMMIT_ROW_HEIGHT }}
                >
                  {commits.slice(start, end).map((commit, offset) => {
                    const index = start + offset;
                    return (
                      <CommitRow
                        key={commit.hash}
                        id={rowId(listId, index)}
                        index={index}
                        setSize={hasMore ? -1 : commits.length}
                        commit={commit}
                        active={index === activeIndex}
                        selected={commit.hash === selectedHash}
                        membersByUserId={membersByUserId}
                        onActivate={activate}
                      />
                    );
                  })}
                </div>
                {loadingMore && (
                  <p role="status" className="flex h-12 items-center justify-center text-sm text-muted-foreground">
                    Loading more commits…
                  </p>
                )}
                {loadMoreError && (
                  <div role="alert" className="flex h-12 items-center justify-center gap-3 text-sm text-destructive">
                    {loadMoreError}
                    <Button type="button" size="sm" variant="outline" onClick={() => void loadMore()}>
                      Retry
                    </Button>
                  </div>
                )}
              </div>
            )}

            <div className="flex justify-end pt-2">
              <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
                Close
              </Button>
            </div>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
