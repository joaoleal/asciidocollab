'use client';

import { useEffect, useRef, useState } from 'react';
import { FolderChevron, NodeIcon } from '@/components/file-tree/node-glyph';
import { useWindowedRows } from '@/hooks/use-windowed-rows';
import { getGitStatus } from '@/lib/api/git';
import type { IgnoredPathsDto } from '@asciidocollab/shared';
import { CHANGE_LIST_MAX_HEIGHT, CHANGE_ROW_HEIGHT } from './pending-changes-list';

/** Where the lazily-read ignored listing stands. */
type IgnoredLoad =
  | { state: 'idle' }
  | { state: 'loading' }
  | { state: 'failed' }
  | { state: 'loaded'; listing: IgnoredPathsDto };

/** The ignored listing's rows: read-only, windowed like the changes list. */
function IgnoredPathRows({ paths }: { paths: readonly string[] }) {
  const viewportHeight = Math.min(CHANGE_LIST_MAX_HEIGHT, paths.length * CHANGE_ROW_HEIGHT);
  const { start, end, offsetTop, totalHeight, onScroll } = useWindowedRows({
    count: paths.length,
    rowHeight: CHANGE_ROW_HEIGHT,
    viewportHeight,
  });
  return (
    <div onScroll={onScroll} style={{ height: viewportHeight }} className="overflow-y-auto rounded-md border border-input">
      <div style={{ height: totalHeight, position: 'relative' }}>
        <ul aria-label="Ignored files" style={{ transform: `translateY(${offsetTop}px)` }}>
          {paths.slice(start, end).map((path) => {
            const isFolder = path.endsWith('/');
            const name = isFolder ? path.slice(0, -1) : path;
            return (
              <li
                key={path}
                title={path}
                style={{ height: CHANGE_ROW_HEIGHT }}
                className="flex items-center gap-1.5 px-2 text-sm text-muted-foreground"
              >
                <NodeIcon type={isFolder ? 'folder' : 'file'} name={name} />
                <span className="min-w-0 truncate">{path}</span>
              </li>
            );
          })}
        </ul>
      </div>
    </div>
  );
}

/** Props for {@link IgnoredFilesSection}. */
export interface IgnoredFilesSectionProperties {
  /** The project whose ignored paths to list. */
  projectId: string;
}

/**
 * The commit dialog's collapsed "Ignored files" section: the paths `.gitignore` keeps out of the
 * repository, for information only — nothing here can be selected or committed. Listing them costs
 * the server a second walk of the working tree, so they are read only once the section is first
 * opened, never on the dialog's own load.
 */
export function IgnoredFilesSection({ projectId }: IgnoredFilesSectionProperties) {
  const [expanded, setExpanded] = useState(false);
  const [load, setLoad] = useState<IgnoredLoad>({ state: 'idle' });

  const onScreen = useRef(true);
  useEffect(() => {
    onScreen.current = true;
    return () => {
      onScreen.current = false;
    };
  }, []);

  const toggle = () => {
    const next = !expanded;
    setExpanded(next);
    if (!next || load.state === 'loading' || load.state === 'loaded') return;
    setLoad({ state: 'loading' });
    getGitStatus(projectId, { includeIgnored: true })
      .then((status) => {
        if (onScreen.current) setLoad({ state: 'loaded', listing: status.ignored ?? { paths: [], truncated: false } });
      })
      .catch(() => {
        if (onScreen.current) setLoad({ state: 'failed' });
      });
  };

  const count = load.state === 'loaded' ? load.listing.paths.length : null;

  return (
    <div className="space-y-1">
      <button
        type="button"
        aria-expanded={expanded}
        onClick={toggle}
        className="flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
      >
        <FolderChevron expanded={expanded} />
        Ignored files{count === null ? '' : ` (${count}${load.state === 'loaded' && load.listing.truncated ? '+' : ''})`}
      </button>
      {expanded && (
        <div className="space-y-1 pl-5">
          {load.state === 'loading' && <p className="text-sm text-muted-foreground">Loading ignored files…</p>}
          {load.state === 'failed' && (
            <p role="alert" className="text-sm text-destructive">
              Couldn&apos;t load the ignored files.
            </p>
          )}
          {load.state === 'loaded' && load.listing.paths.length === 0 && (
            <p className="text-sm text-muted-foreground">No ignored files.</p>
          )}
          {load.state === 'loaded' && load.listing.paths.length > 0 && (
            <>
              <p className="text-xs text-muted-foreground">
                Kept out of the repository by .gitignore — never committed.
                {load.listing.truncated && ` Showing the first ${load.listing.paths.length}.`}
              </p>
              <IgnoredPathRows paths={load.listing.paths} />
            </>
          )}
        </div>
      )}
    </div>
  );
}
