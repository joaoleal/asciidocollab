'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { FileWarning } from 'lucide-react';
import type { LineBreakRecoveryDto, LineBreakRecoveryListingDto } from '@asciidocollab/shared';
import { AppDialog } from '@/components/ui/app-dialog';
import { Button } from '@/components/ui/button';
import { Select, type SelectOption } from '@/components/ui/select';
import { FileDiffEditor } from '@/components/git/file-diff-editor';
import { useDiffViewMode } from '@/hooks/use-diff-view-mode';
import { getDocumentContent } from '@/lib/api/file-content';
import { getFileDiff } from '@/lib/api/git';
import {
  getLineBreakRecovery,
  markLineBreakRecoveryReviewed,
  restoreLineBreakText,
} from '@/lib/api/line-break-recovery';
import { ApiError } from '@/lib/api/transport';

interface LineBreakRecoveryDialogProperties {
  /** The project the file belongs to. */
  projectId: string;
  /** The file to compare, as the notice listed it. */
  file: LineBreakRecoveryListingDto;
  /** Whether the user may restore a text or say the file is right; others may only compare. */
  canEdit: boolean;
  /** Whether the project has a git repository, whose last commit is then offered for comparison. */
  gitConnected: boolean;
  /**
   * Called when the dialog closes.
   *
   * @param changed - Whether the file's text or its listing changed, so that the list is read again.
   */
  onClose: (changed: boolean) => void;
}

/** The earlier versions a file can be compared with. */
type VersionKey = 'firstOpened' | 'lastCommit' | 'asSaved' | 'replaced';

const VERSION_LABELS: Readonly<Record<VersionKey, string>> = {
  firstOpened: 'Before anybody edited it',
  lastCommit: 'Last commit',
  asSaved: 'As saved, before the correction',
  replaced: 'Before the last restore',
};

const VERSION_ORDER: readonly VersionKey[] = ['firstOpened', 'lastCommit', 'asSaved', 'replaced'];

/** What the last commit holds of the file, read only in a git project. */
type CommitVersion =
  | { state: 'none' }
  | { state: 'absent' }
  | { state: 'failed' }
  | { state: 'loaded'; text: string };

type Comparison =
  | { state: 'loading' }
  | { state: 'failed'; message: string }
  | { state: 'loaded'; recovery: LineBreakRecoveryDto; current: string; commit: CommitVersion };

/** Unifies line breaks, so a text read from git compares with the editor's. */
function unixLineBreaks(text: string): string {
  return text.replaceAll('\r\n', '\n').replaceAll('\r', '\n');
}

/** Reads what the last commit holds of the file; a failure only takes that version away. */
async function readLastCommit(projectId: string, path: string): Promise<CommitVersion> {
  try {
    const diff = await getFileDiff(projectId, { path });
    if (diff.status === 'added') return { state: 'absent' };
    if (diff.isBinary || diff.tooLarge) return { state: 'failed' };
    return { state: 'loaded', text: unixLineBreaks(diff.oldContent) };
  } catch {
    return { state: 'failed' };
  }
}

/** Says why a version cannot be chosen, or null when it can. */
function unavailableReason(key: VersionKey, comparison: Extract<Comparison, { state: 'loaded' }>): string | null {
  const { recovery, current, commit } = comparison;
  switch (key) {
    case 'firstOpened': {
      return recovery.firstOpened === null ? 'Not kept: text deleted since then is gone from the saved state' : null;
    }
    case 'lastCommit': {
      if (commit.state === 'none') return 'This project has no git repository';
      if (commit.state === 'absent') return 'The file is not in the last commit';
      return commit.state === 'failed' ? 'Could not be read from git' : null;
    }
    case 'asSaved': {
      return recovery.asSaved === current ? 'The same as the current text' : null;
    }
    case 'replaced': {
      return recovery.replaced === null ? 'Nothing was restored yet' : null;
    }
  }
}

/** The text of a version that can be chosen. */
function versionText(key: VersionKey, comparison: Extract<Comparison, { state: 'loaded' }>): string | null {
  const { recovery, commit } = comparison;
  switch (key) {
    case 'firstOpened': {
      return recovery.firstOpened;
    }
    case 'lastCommit': {
      return commit.state === 'loaded' ? commit.text : null;
    }
    case 'asSaved': {
      return recovery.asSaved;
    }
    case 'replaced': {
      return recovery.replaced;
    }
  }
}

/** Says what the correction found, above the comparison. */
function verdictText(recovery: LineBreakRecoveryDto): string {
  return recovery.verdict === 'repaired'
    ? 'One character typed after a Windows line break was saved one place too early per line break, and was moved back to where it was typed. Check that the text is right.'
    : 'Text typed in this file after a Windows line break may have been saved too early, and where it belongs cannot be proven. Compare it with an earlier version, and restore that version if the current text is wrong.';
}

/**
 * Compares a file an earlier editor fault may have damaged with an earlier version of it, and restores
 * that version in one step. The versions are the text before anybody edited it, the copy kept before
 * the correction, the text the last restore replaced and, in a git project, the last commit. The server
 * refuses a restore when the file changed since the comparison was shown, and keeps the replaced text.
 */
export function LineBreakRecoveryDialog({ projectId, file, canEdit, gitConnected, onClose }: LineBreakRecoveryDialogProperties) {
  const [comparison, setComparison] = useState<Comparison>({ state: 'loading' });
  const [chosen, setChosen] = useState<VersionKey | null>(null);
  const [busy, setBusy] = useState<'restore' | 'reviewed' | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [changed, setChanged] = useState(false);
  const [mode, setMode] = useDiffViewMode();

  const load = useCallback(() => {
    let active = true;
    setComparison({ state: 'loading' });
    Promise.all([
      getLineBreakRecovery(projectId, file.fileNodeId),
      getDocumentContent(projectId, file.fileNodeId),
      gitConnected ? readLastCommit(projectId, file.path) : Promise.resolve<CommitVersion>({ state: 'none' }),
    ]).then(
      ([recovery, current, commit]) => {
        if (active) setComparison({ state: 'loaded', recovery, current: unixLineBreaks(current), commit });
      },
      (error: unknown) => {
        if (!active) return;
        const message = error instanceof Error ? error.message : String(error);
        setComparison({ state: 'failed', message: `Could not load the comparison: ${message}` });
      },
    );
    return () => {
      active = false;
    };
  }, [projectId, file.fileNodeId, file.path, gitConnected]);

  useEffect(load, [load]);

  const options = useMemo<SelectOption<VersionKey>[]>(() => {
    if (comparison.state !== 'loaded') return [];
    return VERSION_ORDER.map((key) => ({
      value: key,
      label: VERSION_LABELS[key],
      unavailable: unavailableReason(key, comparison),
    }));
  }, [comparison]);

  const selected = useMemo<VersionKey | null>(() => {
    if (comparison.state !== 'loaded') return null;
    if (chosen !== null && unavailableReason(chosen, comparison) === null) return chosen;
    return VERSION_ORDER.find((key) => unavailableReason(key, comparison) === null) ?? null;
  }, [comparison, chosen]);

  const close = () => onClose(changed);

  const restore = async () => {
    if (comparison.state !== 'loaded' || selected === null) return;
    const text = versionText(selected, comparison);
    if (text === null) return;
    setBusy('restore');
    setActionError(null);
    setNotice(null);
    try {
      await restoreLineBreakText(projectId, file.fileNodeId, { text, shownCurrent: comparison.current });
      setChanged(true);
      setChosen(selected);
      setNotice(`The file now holds the version "${VERSION_LABELS[selected]}". The text it replaced is kept: choose "${VERSION_LABELS.replaced}" to compare or restore it.`);
      load();
    } catch (error) {
      if (error instanceof ApiError && error.code === 'CONTENT_CHANGED') {
        setActionError('Nothing was restored: the file changed while you were comparing. The comparison now shows its current text; check it and try again.');
        load();
      } else {
        const message = error instanceof Error ? error.message : String(error);
        setActionError(`Nothing was restored: ${message}`);
      }
    } finally {
      setBusy(null);
    }
  };

  const markReviewed = async () => {
    setBusy('reviewed');
    setActionError(null);
    try {
      await markLineBreakRecoveryReviewed(projectId, file.fileNodeId);
      onClose(true);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      setActionError(`Could not record that the text is right: ${message}`);
    } finally {
      setBusy(null);
    }
  };

  const loaded = comparison.state === 'loaded' ? comparison : null;
  const versionTextShown = loaded && selected !== null ? versionText(selected, loaded) : null;
  const readOnlyReason = canEdit ? null : 'Only editors of this project can change the file';
  const restoreReason =
    readOnlyReason ??
    (loaded === null ? 'The comparison is still loading' : null) ??
    (versionTextShown === null ? 'There is no earlier version to restore' : null) ??
    (loaded !== null && versionTextShown === loaded.current ? 'The file already holds this version' : null);

  return (
    <AppDialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
      icon={FileWarning}
      title={`Check ${file.path}`}
      description={loaded ? verdictText(loaded.recovery) : 'Loading the versions of this file…'}
      size="full"
      body="fill"
      dismissal="escape"
      error={comparison.state === 'failed' ? comparison.message : actionError}
      data-testid="line-break-recovery-dialog"
      footer={
        <>
          <Button variant="outline" onClick={close}>Close</Button>
          <Button
            variant="outline"
            disabledReason={readOnlyReason ?? (loaded === null ? 'The comparison is still loading' : null)}
            busy={busy === 'reviewed'}
            onClick={() => void markReviewed()}
          >
            The text is right
          </Button>
          <Button disabledReason={restoreReason} busy={busy === 'restore'} onClick={() => void restore()}>
            Restore this version
          </Button>
        </>
      }
    >
      {comparison.state === 'loading' && <p className="text-sm text-muted-foreground">Loading the comparison…</p>}
      {comparison.state === 'failed' && (
        <div>
          <Button variant="outline" onClick={load}>Try again</Button>
        </div>
      )}
      {loaded && (
        <div className="flex min-h-0 flex-1 flex-col gap-3">
          {notice && <p role="status" className="text-sm">{notice}</p>}
          <div className="flex shrink-0 flex-wrap items-center gap-3 text-sm">
            <span>Compare the current text (right) with:</span>
            {selected === null ? (
              <span>No earlier version of this file is kept.</span>
            ) : (
              <Select aria-label="Earlier version" value={selected} onChange={setChosen} options={options} />
            )}
            <Select
              aria-label="Layout"
              value={mode}
              onChange={setMode}
              options={[
                { value: 'split', label: 'Side by side' },
                { value: 'unified', label: 'Inline' },
              ]}
            />
          </div>
          {versionTextShown !== null && (
            <section aria-label="Comparison" className="min-h-0 min-w-0 flex-1 overflow-hidden rounded-md border">
              <FileDiffEditor
                diff={{
                  path: file.path,
                  status: 'modified',
                  oldContent: versionTextShown,
                  newContent: loaded.current,
                  isBinary: false,
                  tooLarge: false,
                }}
                mode={mode}
              />
            </section>
          )}
        </div>
      )}
    </AppDialog>
  );
}
