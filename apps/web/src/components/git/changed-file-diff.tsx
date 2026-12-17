'use client';

/**
 * The right-hand side of every "which files, and what changed in them" view (a commit, the discard
 * confirmation): the selected file's path, the layout switch, and its diff. A file's two texts are
 * fetched when it is first selected and kept while the view is open, so going back to it is instant.
 */
import { useEffect, useRef, useState } from 'react';
import { ArrowRight, Columns2, Rows2 } from 'lucide-react';
import type { FileDiffDto } from '@asciidocollab/shared';
import { FileDiffEditor, type DiffLineFocus } from '@/components/git/file-diff-editor';
import { SegmentedControl, type SegmentedOption } from '@/components/ui/segmented-control';
import { getFileDiff } from '@/lib/api/git';
import { ApiError } from '@/lib/api/transport';
import { useDiffViewMode, type DiffViewMode } from '@/hooks/use-diff-view-mode';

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

/** The changed file to draw, by its path after and (for a rename) before the change. */
export interface ChangedFile {
  /** The file's repository-relative path after the change. */
  path: string;
  /** Where it was before, for a rename or copy. */
  oldPath?: string;
}

/** How throwing a file's uncommitted changes away would change it. */
export interface UndoneChange {
  /** Names the file's state afterwards, over its pane. */
  afterHeading: string;
  /** The commit whose version of the file comes back; omitted for the last commit. */
  commit?: string;
}

/** Props for {@link ChangedFileDiff}. */
export interface ChangedFileDiffProperties {
  /** The project whose repository the change belongs to. */
  projectId: string;
  /** The file to show. */
  file: ChangedFile;
  /** The commit whose change to show; omitted for the uncommitted working tree. */
  commit?: string;
  /** Identifies the list the file was picked from: texts read for another list are read again. */
  revision?: string;
  /** A line of the new side to reveal and mark, if any. */
  focus?: DiffLineFocus;
  /**
   * Draws the change that throwing the file's uncommitted changes away makes: from the file as it is
   * now to the file afterwards, so that what goes away is marked as removed, as in every other diff.
   */
  undone?: UndoneChange;
}

const LAYOUTS: readonly SegmentedOption<DiffViewMode>[] = [
  { value: 'split', label: 'Side by side', icon: <Columns2 /> },
  { value: 'unified', label: 'Inline', icon: <Rows2 /> },
];

/** What has been read so far, for one list of files. */
interface LoadedDiffs {
  source: string;
  diffs: ReadonlyMap<string, FileDiffDto>;
  errors: ReadonlyMap<string, string>;
}

/** Reads the uncommitted change and turns it round: from the file now to the file once it is undone. */
async function readUndoneDiff(projectId: string, file: ChangedFile, commit: string | undefined): Promise<FileDiffDto> {
  const { path } = file;
  const [uncommitted, restored] = await Promise.all([
    getFileDiff(projectId, file),
    commit === undefined ? null : getFileDiff(projectId, { path, commit }),
  ]);
  return {
    ...uncommitted,
    oldContent: uncommitted.newContent,
    newContent: restored === null ? uncommitted.oldContent : restored.newContent,
    isBinary: uncommitted.isBinary || (restored?.isBinary ?? false),
    tooLarge: uncommitted.tooLarge || (restored?.tooLarge ?? false),
  };
}

/** Names the two states an undone change goes between: over their panes, or in one line when inline. */
function UndoneHeadings({ mode, after }: { mode: DiffViewMode; after: string }) {
  if (mode === 'unified') {
    return (
      <p className="flex shrink-0 items-center gap-1.5 border-b px-3 py-1 text-xs font-semibold">
        Now <ArrowRight className="h-3.5 w-3.5" role="img" aria-label="to" /> {after}
      </p>
    );
  }
  return (
    <div className="grid shrink-0 grid-cols-2 border-b text-xs font-semibold">
      <h3 className="px-3 py-1">Now</h3>
      <h3 className="px-3 py-1 pl-5">{after}</h3>
    </div>
  );
}

/**
 * Shows one changed file's diff, side by side or inline as the viewer last chose.
 *
 * @param props - The file and the change it belongs to.
 * @returns The path, the layout switch and the diff.
 */
export function ChangedFileDiff({ projectId, file, commit, revision, focus, undone }: ChangedFileDiffProperties) {
  const [mode, setMode] = useDiffViewMode();
  const undoing = undone !== undefined;
  const restoredFrom = undone?.commit;
  const source = `${projectId}|${commit ?? ''}|${revision ?? ''}|${undoing ? `undone ${restoredFrom ?? ''}` : ''}`;
  const [loaded, setLoaded] = useState<LoadedDiffs>({ source, diffs: new Map(), errors: new Map() });
  const loadedReference = useRef(loaded);
  loadedReference.current = loaded;
  const { path, oldPath } = file;
  const diff = loaded.source === source ? loaded.diffs.get(path) : undefined;
  const error = loaded.source === source ? loaded.errors.get(path) : undefined;

  useEffect(() => {
    const known = loadedReference.current;
    if (known.source === source && known.diffs.has(path)) return;
    let active = true;
    const store = (change: (current: LoadedDiffs) => Partial<LoadedDiffs>) => {
      if (!active) return;
      setLoaded((current) => {
        const base = current.source === source ? current : { source, diffs: new Map(), errors: new Map() };
        return { ...base, ...change(base) };
      });
    };
    store(({ errors }) => ({ errors: new Map([...errors].filter(([failed]) => failed !== path)) }));
    const changed = { path, ...(oldPath === undefined ? {} : { oldPath }) };
    const reading = undoing
      ? readUndoneDiff(projectId, changed, restoredFrom)
      : getFileDiff(projectId, { ...changed, ...(commit === undefined ? {} : { commit }) });
    reading
      .then((result) => store(({ diffs }) => ({ diffs: new Map(diffs).set(path, result) })))
      .catch((error_: unknown) => {
        const text = describeDiffLoadFailure(error_, "Couldn't load this file's diff.");
        store(({ errors }) => ({ errors: new Map(errors).set(path, text) }));
      });
    return () => {
      active = false;
    };
  }, [projectId, source, commit, path, oldPath, undoing, restoredFrom]);

  return (
    <div className="flex h-full min-h-0 min-w-0 flex-col">
      <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 border-b px-3 py-1.5 text-xs">
        <span className="min-w-0 break-all font-mono">{path}</span>
        {oldPath !== undefined && (
          <span className="min-w-0 break-all text-muted-foreground">
            {undoing ? 'goes back to' : 'renamed from'} {oldPath}
          </span>
        )}
        <span className="ml-auto">
          <SegmentedControl label="Diff layout" options={LAYOUTS} value={mode} onChange={setMode} />
        </span>
      </div>
      {undone !== undefined && diff !== undefined && !diff.isBinary && !diff.tooLarge && (
        <UndoneHeadings mode={mode} after={undone.afterHeading} />
      )}
      <div className="min-h-0 flex-1">
        {error !== undefined && (
          <div role="alert" className="m-3 rounded-md bg-destructive/10 p-2 text-sm text-destructive">
            {error}
          </div>
        )}
        {error === undefined && diff === undefined && <p className="p-3 text-sm text-muted-foreground">Loading diff…</p>}
        {diff !== undefined && <FileDiffEditor diff={diff} mode={mode} {...(focus === undefined ? {} : { focus })} />}
      </div>
    </div>
  );
}
