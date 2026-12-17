'use client';

import { useCallback, useEffect, useState } from 'react';
import type { LineBreakRecoveryListingDto } from '@asciidocollab/shared';
import { Button } from '@/components/ui/button';
import { listLineBreakRecoveries } from '@/lib/api/line-break-recovery';
import { LineBreakRecoveryDialog } from '@/components/editor/line-break-recovery-dialog';

interface LineBreakRecoveryNoticeProperties {
  /** The project whose files are listed. */
  projectId: string;
  /** Whether the user may restore a text or say a file is right; others may only compare. */
  canEdit: boolean;
  /** Whether the project has a git repository, whose last commit is then offered for comparison. */
  gitConnected: boolean;
}

type Listing =
  | { state: 'loading' }
  | { state: 'failed' }
  | { state: 'loaded'; files: LineBreakRecoveryListingDto[] };

/** Says, in the bar, what happened to one file. */
function describe({ path, verdict }: LineBreakRecoveryListingDto): string {
  return verdict === 'repaired'
    ? `${path}: one character typed in the wrong place was moved back to where it was typed.`
    : `${path}: text typed here may have been saved in the wrong place.`;
}

/**
 * Tells the members of a project which files an earlier editor fault may have damaged. That editor
 * counted a Windows line break as one character where the shared text held two, so text typed after
 * one could be saved too early. Each file can be compared with an earlier version, restored from it in
 * one step, or confirmed as right. Shows nothing when there is nothing to look at.
 */
export function LineBreakRecoveryNotice({ projectId, canEdit, gitConnected }: LineBreakRecoveryNoticeProperties) {
  const [listing, setListing] = useState<Listing>({ state: 'loading' });
  const [comparing, setComparing] = useState<LineBreakRecoveryListingDto | null>(null);

  const load = useCallback(() => {
    let current = true;
    listLineBreakRecoveries(projectId).then(
      (files) => { if (current) setListing({ state: 'loaded', files }); },
      () => { if (current) setListing({ state: 'failed' }); },
    );
    return () => { current = false; };
  }, [projectId]);

  useEffect(load, [load]);

  if (listing.state === 'loading') return null;
  if (listing.state === 'failed') {
    return (
      <div role="status" data-testid="line-break-recovery-notice" className="flex shrink-0 items-center gap-2 border-b border-[hsl(var(--warning-border))] bg-[hsl(var(--warning-bg))] px-6 py-2 text-sm text-[hsl(var(--warning))]">
        <span>Could not check whether files of this project need to be looked at after the line break fault.</span>
        <Button size="compact" variant="outline" onClick={load}>Check again</Button>
      </div>
    );
  }
  if (listing.files.length === 0) return null;
  return (
    <div role="status" data-testid="line-break-recovery-notice" className="shrink-0 border-b border-[hsl(var(--warning-border))] bg-[hsl(var(--warning-bg))] text-[hsl(var(--warning))]">
      <p className="px-6 pt-2 text-sm">
        An earlier version of the editor counted Windows line breaks wrongly, and may have saved text in the wrong place.
        A copy of each file was kept before it was corrected. Compare these files with an earlier version:
      </p>
      {listing.files.map((file) => (
        <div key={file.fileNodeId} className="flex flex-wrap items-center gap-2 px-6 py-1 text-sm">
          <span>{describe(file)}</span>
          <Button size="compact" variant="outline" onClick={() => setComparing(file)}>Compare</Button>
        </div>
      ))}
      <div className="pb-2" />
      {comparing && (
        <LineBreakRecoveryDialog
          projectId={projectId}
          file={comparing}
          canEdit={canEdit}
          gitConnected={gitConnected}
          onClose={(changed) => {
            setComparing(null);
            if (changed) load();
          }}
        />
      )}
    </div>
  );
}
