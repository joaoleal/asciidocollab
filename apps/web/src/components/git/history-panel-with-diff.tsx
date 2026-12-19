'use client';

/**
 * Wires `HistoryPanel`'s `onSelectCommit` seam to `CommitDiffDialog`: selecting a commit opens that
 * whole commit — its changed files and each file's diff against the commit's first parent (a root
 * commit against nothing). A file-scoped history opens the commit on that file.
 */
import { useState } from 'react';
import { HistoryPanel } from '@/components/git/history-panel';
import { CommitDiffDialog } from '@/components/git/commit-diff-dialog';
import type { CommitDto } from '@asciidocollab/shared';

/** Props for {@link HistoryPanelWithDiff} — the same surface `HistoryPanel` exposes, minus the `onSelectCommit` seam this component now owns. */
export interface HistoryPanelWithDiffProperties {
  /** The project whose connected repository's history is being viewed. */
  projectId: string;
  /** Whether the history panel is currently shown. */
  open: boolean;
  /**
   * Called whenever the history panel asks to open or close.
   *
   * @param open - True to show the panel, false to hide it.
   */
  onOpenChange: (open: boolean) => void;
  /** Project-relative path to scope the history to a single file. Omitted for the whole repository. */
  path?: string;
  /** Maximum number of commits to load. Omitted to use the server's default. */
  limit?: number;
}

/** Hosts `HistoryPanel` and the `CommitDiffDialog` it opens when a commit row is selected. */
export function HistoryPanelWithDiff({ projectId, open, onOpenChange, path, limit }: HistoryPanelWithDiffProperties) {
  const [diffCommit, setDiffCommit] = useState<CommitDto | null>(null);

  return (
    <>
      <HistoryPanel
        projectId={projectId}
        open={open}
        onOpenChange={onOpenChange}
        path={path}
        limit={limit}
        onSelectCommit={setDiffCommit}
      />
      <CommitDiffDialog
        projectId={projectId}
        open={diffCommit !== null}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) setDiffCommit(null);
        }}
        commit={diffCommit}
        focus={path === undefined ? null : { path }}
      />
    </>
  );
}
