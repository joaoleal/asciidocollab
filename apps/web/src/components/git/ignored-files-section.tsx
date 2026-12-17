'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { getGitStatus } from '@/lib/api/git';
import type { IgnoredPathsDto } from '@asciidocollab/shared';
import { FileList, FileListSection, type FileListView } from './file-list';
import type { FileListEntry } from './pending-changes-model';

/** The ignored listing's height cap, in px — lower than the changes list's, which stays the focus. */
const IGNORED_LIST_MAX_HEIGHT = 208;

/** Where the ignored listing read stands. */
type IgnoredLoad = { state: 'loading' } | { state: 'failed' } | { state: 'loaded'; listing: IgnoredPathsDto };

/** Props for {@link IgnoredFilesSection}. */
export interface IgnoredFilesSectionProperties {
  /** The project whose ignored paths to list. */
  projectId: string;
  /** Flat list or folder tree — the same choice the changes list above it uses. */
  view: FileListView;
}

/**
 * The commit dialog's "Ignored files" section: the paths `.gitignore` keeps out of the repository,
 * for information only — nothing here can be selected or committed. Collapsed by default, with the
 * count in its header, so it never pushes the changes list out of reach. The listing is cheap to
 * read — a folder holding only ignored files (`node_modules/`, a build folder) arrives as ONE entry,
 * shown as a single folder row that is never expanded — so it is read alongside the dialog to give
 * that count; a failed read is retried when the section is opened. When expanded it is the same
 * windowed, height-capped {@link FileList} as the changes, and a capped listing says how many it
 * left out.
 */
export function IgnoredFilesSection({ projectId, view }: IgnoredFilesSectionProperties) {
  const [load, setLoad] = useState<IgnoredLoad>({ state: 'loading' });

  const onScreen = useRef(true);
  useEffect(() => {
    onScreen.current = true;
    return () => {
      onScreen.current = false;
    };
  }, []);

  const fetchListing = useCallback(() => {
    getGitStatus(projectId, { includeIgnored: true })
      .then((status) => {
        if (!onScreen.current) return;
        setLoad({ state: 'loaded', listing: status.ignored ?? { paths: [], truncated: false, totalCount: 0 } });
      })
      .catch(() => {
        if (onScreen.current) setLoad({ state: 'failed' });
      });
  }, [projectId]);

  // Read as the dialog opens: the header's count needs it.
  useEffect(() => {
    fetchListing();
  }, [fetchListing]);

  const entries = useMemo<FileListEntry[]>(
    () => (load.state === 'loaded' ? load.listing.paths.map((path) => ({ path, kind: 'ignored' })) : []),
    [load],
  );

  const onExpandedChange = (expanded: boolean) => {
    if (!expanded || load.state !== 'failed') return;
    setLoad({ state: 'loading' });
    fetchListing();
  };

  return (
    <FileListSection
      title="Ignored files"
      count={load.state === 'loaded' ? load.listing.totalCount.toLocaleString() : undefined}
      onExpandedChange={onExpandedChange}
    >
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
            Kept out of the repository by .gitignore, so never committed. A folder shown as one row is ignored as a
            whole.
          </p>
          <FileList entries={entries} view={view} label="Ignored files" maxHeight={IGNORED_LIST_MAX_HEIGHT} />
          {load.listing.truncated && (
            <p className="text-xs text-muted-foreground">
              Showing the first {load.listing.paths.length.toLocaleString()};{' '}
              {(load.listing.totalCount - load.listing.paths.length).toLocaleString()} more are not listed.
            </p>
          )}
        </>
      )}
    </FileListSection>
  );
}
