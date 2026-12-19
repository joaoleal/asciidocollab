'use client';

/**
 * Three-way conflict resolver for one non-binary conflicting file, laid out like IntelliJ's or
 * meld's: "ours" read-only on the left, "theirs" read-only on the right, and the editable RESULT in
 * the middle. The result starts as the merge base with every non-conflicting change from both sides
 * already applied; each true conflict is an unresolved region the author settles by accepting the
 * left side, the right side, both (in either order), or by ignoring both and keeping (or hand-editing)
 * the result. A counter and next/previous navigation track what is left, the three panes scroll
 * together, every pane wraps long lines and highlights the file like the main editor does, and the
 * resolver fills the height its container gives it, scrolling only inside the panes.
 *
 * The merge itself is computed by the pure `@/lib/git/three-way-merge` module, and the panes are
 * three plain `EditorView`s rather than `@codemirror/merge`'s two-document `MergeView`: one shared,
 * editable middle document cannot belong to two `MergeView`s, and keeping hunk tracking in one place
 * (the result pane's state, `@/lib/codemirror/merge-resolution`) means both side panes are diffed
 * against the same live result.
 *
 * On save, the result pane's text, with the file's own line endings put back, becomes the caller's
 * `mergedContent`; this component never calls
 * `resolve` itself, so the panel decides what resolution that content is saved under.
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Compartment, EditorState, type Extension } from '@codemirror/state';
import { EditorView, keymap, lineNumbers, highlightActiveLine } from '@codemirror/view';
import { defaultKeymap, history, historyKeymap } from '@codemirror/commands';
import {
  ArrowLeft,
  ArrowRight,
  Check,
  ChevronDown,
  ChevronUp,
  Combine,
  Loader2,
  RotateCcw,
  Save,
  type LucideIcon,
} from 'lucide-react';
import { Button, IconButton } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { SCROLL_AREA_CLASS } from '@/components/ui/scroll-area';
import { GitDialogError } from '@/components/git/git-dialog-error';
import {
  drawConnectorGutter,
  MergeConnectorGutter,
  type ConnectorHunk,
  type ConnectorRegion,
} from '@/components/git/merge-connector-gutter';
import { DEFAULT_CONFLICT_SIDE_LABELS, type ConflictSideLabels } from '@/lib/git/conflict-side-labels';
import { createFrameScheduler } from '@/lib/codemirror/merge-connectors';
import { getConflictStages } from '@/lib/api/git';
import { restoreLineEndings, withUnixLineEndings, type LineEndingSources } from '@/lib/git/line-endings';
import { computeThreeWayMerge, nextConflictIndex, type ThreeWayMerge } from '@/lib/git/three-way-merge';
import { createWordDiffMemo } from '@/lib/git/word-diff';
import { fileHighlightingExtensions, loadFileLanguage } from '@/lib/codemirror/file-language';
import {
  alignmentSegments,
  applyHunkAction,
  getActiveHunk,
  getMergeHunks,
  mergeResultExtension,
  mergeTone,
  mergeSideExtension,
  setActiveHunkEffect,
  setSideHunksEffect,
  sideHunksFor,
  unresolvedConflictCount,
  type ResolverAction,
} from '@/lib/codemirror/merge-resolution';
import { syncMergeScroll } from '@/lib/codemirror/merge-scroll-sync';
import type { ConflictStagesDto } from '@asciidocollab/shared';

/** Props for {@link ConflictMergeEditor}. */
export interface ConflictMergeEditorProperties {
  /** The project the conflicting file belongs to. */
  projectId: string;
  /** The conflicting file's project-relative path; its extension picks the syntax highlighting. */
  path: string;
  /** Whose version each side pane holds; git's own names when omitted. */
  sideLabels?: ConflictSideLabels;
  /**
   * Told whenever the result starts or stops differing from what the merge produced, so the caller
   * can warn before throwing unsaved work away.
   *
   * @param dirty - Whether there is unsaved work.
   */
  onDirtyChange?: (dirty: boolean) => void;
  /**
   * Called with the result pane's full text, in the file's own line endings, once Save is clicked (and, with conflicts still
   * unresolved, confirmed).
   *
   * @param mergedContent - The final merged text.
   * @param stagesVersion - The version of the two sides it was made from.
   */
  onSave: (mergedContent: string, stagesVersion: string) => void | Promise<void>;
  /** Called when the editor is dismissed without saving. */
  onCancel: () => void;
}

/** What the toolbar shows about the result pane's hunks; refreshed on every result update. */
interface ResolverStatus {
  /** How many conflicts the merge produced in total. */
  conflictTotal: number;
  /** How many are still undecided. */
  unresolved: number;
  /** 1-based position of the active hunk among the conflicts, or null when it is not a conflict. */
  activeConflictNumber: number | null;
  /** Whether a hunk is active, so the toolbar's actions have a target. */
  hasActive: boolean;
}

const EMPTY_STATUS: ResolverStatus = { conflictTotal: 0, unresolved: 0, activeConflictNumber: null, hasActive: false };

function readStatus(state: EditorState): ResolverStatus {
  const hunks = getMergeHunks(state);
  const active = getActiveHunk(state);
  const conflictIndexes = hunks.flatMap((hunk, index) => (hunk.kind === 'conflict' ? [index] : []));
  const position = active === null ? -1 : conflictIndexes.indexOf(active);
  return {
    conflictTotal: conflictIndexes.length,
    unresolved: unresolvedConflictCount(state),
    activeConflictNumber: position === -1 ? null : position + 1,
    hasActive: active !== null,
  };
}

function plural(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? '' : 's'}`;
}

function remainingText(status: ResolverStatus): string {
  if (status.conflictTotal === 0) return 'No conflicts — the changes merged cleanly';
  if (status.unresolved === 0) return 'All conflicts resolved';
  return `${plural(status.unresolved, 'conflict')} remaining`;
}

/**
 * Editor chrome shared by all three panes: line numbers, a scroller filling the pane, and wrapped
 * lines. Wrapping is what keeps a pane from ever scrolling sideways: unwrapped, a long line makes the
 * content wider than the pane, and anything that brings it into view — focusing it, a pointer
 * resting on it — slides it left by the line-number gutter's width. The panes still scroll together
 * line for line, since the scroll sync aligns by line blocks, however many rows each wraps onto.
 */
function paneExtensions(path: string, language: Compartment, ariaLabel: string): Extension[] {
  return [
    lineNumbers(),
    EditorView.lineWrapping,
    fileHighlightingExtensions(path),
    language.of([]),
    EditorView.contentAttributes.of({ 'aria-label': ariaLabel }),
    EditorView.theme({ '&': { height: '100%' }, '.cm-scroller': { overflow: 'auto' } }),
  ];
}

const READ_ONLY: Extension = [EditorState.readOnly.of(true), EditorView.editable.of(false)];

/** One toolbar action: what it does, its icon, and its label and tooltip for the given side names. */
interface ToolbarAction {
  action: ResolverAction;
  icon: LucideIcon;
  label: (labels: ConflictSideLabels) => string;
  title: (labels: ConflictSideLabels) => string;
}

/**
 * The per-conflict actions shown as buttons, in display order, each with an icon of its own. Side
 * actions say which pane they take from by its own short name, and the tooltip names the pane in full
 * with where it sits; the arrow points from that pane into the result, like the gutter arrows.
 */
const TOOLBAR_ACTIONS: readonly ToolbarAction[] = [
  {
    action: 'ours',
    icon: ArrowRight,
    label: (labels) => `Use ${labels.oursShort}`,
    title: (labels) => `Replace the conflict with ${labels.ours} (left pane)`,
  },
  {
    action: 'theirs',
    icon: ArrowLeft,
    label: (labels) => `Use ${labels.theirsShort}`,
    title: (labels) => `Replace the conflict with ${labels.theirs} (right pane)`,
  },
  {
    action: 'mark-resolved',
    icon: Check,
    label: () => 'Mark resolved',
    title: () => "Keep the result's text for the conflict as it is (edit it first if you like) and mark it resolved",
  },
];

/**
 * The two ways to keep both sides, spelled out in one "Keep both" menu: as buttons of their own they
 * would differ only in the order of the same two arrows.
 */
const KEEP_BOTH_ACTIONS: ReadonlyArray<{ action: ResolverAction; label: (labels: ConflictSideLabels) => string }> = [
  { action: 'ours-then-theirs', label: (labels) => `Both, ${labels.oursShort} first` },
  { action: 'theirs-then-ours', label: (labels) => `Both, ${labels.theirsShort} first` },
];

/** The regions the gutters draw, read from the result pane's state. */
function readConnectors(state: EditorState): ConnectorHunk[] {
  const active = getActiveHunk(state);
  return getMergeHunks(state).map((hunk, index) => ({
    index,
    conflictNumber: hunk.conflictNumber,
    tone: mergeTone(hunk.conflictNumber),
    active: index === active,
    unresolved: !hunk.resolved,
  }));
}

/** A cheap identity for a connector list, so an unchanged one does not re-render the gutters. */
function connectorsKey(connectors: readonly ConnectorHunk[]): string {
  return connectors.map((hunk) => `${hunk.tone ?? '-'}${hunk.active ? 'a' : ''}${hunk.unresolved ? 'u' : ''}`).join(',');
}

/** The three mounted panes, kept together so actions and navigation can reach any of them. */
interface Panes {
  ours: EditorView;
  result: EditorView;
  theirs: EditorView;
}

/** Props for the mounted three-pane resolver (stages already loaded and textual). */
interface ThreePaneResolverProperties {
  path: string;
  merge: ThreeWayMerge;
  ours: string;
  theirs: string;
  labels: ConflictSideLabels;
  onDirtyChange?: (dirty: boolean) => void;
  onSave: (mergedContent: string) => void | Promise<void>;
  onCancel: () => void;
}

function ThreePaneResolver({ path, merge, ours, theirs, labels, onDirtyChange, onSave, onCancel }: ThreePaneResolverProperties) {
  const oursReference = useRef<HTMLDivElement>(null);
  const resultReference = useRef<HTMLDivElement>(null);
  const theirsReference = useRef<HTMLDivElement>(null);
  const leftGutterReference = useRef<HTMLDivElement>(null);
  const rightGutterReference = useRef<HTMLDivElement>(null);
  const gridReference = useRef<HTMLDivElement>(null);
  const panesReference = useRef<Panes | null>(null);
  const scheduleReference = useRef<() => void>(() => undefined);
  const dirtyReference = useRef(false);
  const onDirtyChangeReference = useRef(onDirtyChange);
  onDirtyChangeReference.current = onDirtyChange;
  const [status, setStatus] = useState<ResolverStatus>(EMPTY_STATUS);
  const [connectors, setConnectors] = useState<ConnectorHunk[]>([]);
  const [saving, setSaving] = useState(false);
  const [confirmingUnresolved, setConfirmingUnresolved] = useState(false);

  useEffect(() => {
    if (!oursReference.current || !resultReference.current || !theirsReference.current) return;
    const language = new Compartment();
    let panes: Panes | null = null;

    // Every trigger in a frame (three panes scrolling together, a resize, an edit) costs one redraw,
    // and none can fire once the resolver is gone.
    const scheduler = createFrameScheduler(() => {
      if (!panes) return;
      const { ours: oursPane, result, theirs: theirsPane } = panes;
      const hunks = getMergeHunks(result.state);
      const region = (pick: (hunk: (typeof hunks)[number]) => ConnectorRegion) => (index: number) => {
        const hunk = hunks[index];
        return hunk ? pick(hunk) : undefined;
      };
      if (leftGutterReference.current) {
        drawConnectorGutter(leftGutterReference.current, 'left', oursPane, result, region((hunk) => ({ left: hunk.ours, right: hunk })));
      }
      if (rightGutterReference.current) {
        drawConnectorGutter(rightGutterReference.current, 'right', result, theirsPane, region((hunk) => ({ left: hunk, right: hunk.theirs })));
      }
    }, globalThis);
    scheduleReference.current = () => scheduler.schedule();
    const redrawOnLayout = EditorView.updateListener.of((update) => {
      if (update.docChanged || update.geometryChanged || update.viewportChanged || update.heightChanged) scheduler.schedule();
    });

    const oursView = new EditorView({
      parent: oursReference.current,
      state: EditorState.create({
        doc: ours,
        extensions: [
          paneExtensions(path, language, `${labels.ours} — left pane, read-only`),
          READ_ONLY,
          mergeSideExtension(),
          redrawOnLayout,
        ],
      }),
    });
    const theirsView = new EditorView({
      parent: theirsReference.current,
      state: EditorState.create({
        doc: theirs,
        extensions: [
          paneExtensions(path, language, `${labels.theirs} — right pane, read-only`),
          READ_ONLY,
          mergeSideExtension(),
          redrawOnLayout,
        ],
      }),
    });
    const initialUnresolved = merge.hunks.filter((hunk) => hunk.kind === 'conflict').length;
    // One memo per side pane: a keystroke re-diffs only the region it edits, not all of them.
    const oursWords = createWordDiffMemo();
    const theirsWords = createWordDiffMemo();
    const pushToSides = (state: EditorState) => {
      oursView.dispatch({ effects: setSideHunksEffect.of(sideHunksFor(state, 'ours', oursWords)) });
      theirsView.dispatch({ effects: setSideHunksEffect.of(sideHunksFor(state, 'theirs', theirsWords)) });
      setStatus(readStatus(state));
      const next = readConnectors(state);
      setConnectors((current) => (connectorsKey(current) === connectorsKey(next) ? current : next));
      const dirty = state.doc.toString() !== merge.result || unresolvedConflictCount(state) !== initialUnresolved;
      if (dirty !== dirtyReference.current) {
        dirtyReference.current = dirty;
        onDirtyChangeReference.current?.(dirty);
      }
      scheduler.schedule();
    };
    const resultView = new EditorView({
      parent: resultReference.current,
      state: EditorState.create({
        doc: merge.result,
        extensions: [
          paneExtensions(path, language, 'Result — middle pane, editable'),
          history(),
          keymap.of([...defaultKeymap, ...historyKeymap]),
          highlightActiveLine(),
          mergeResultExtension(merge.hunks),
          redrawOnLayout,
          EditorView.updateListener.of((update) => {
            if (update.transactions.length > 0) pushToSides(update.state);
          }),
        ],
      }),
    });
    panes = { ours: oursView, result: resultView, theirs: theirsView };
    panesReference.current = panes;
    pushToSides(resultView.state);

    const stopScrollSync = syncMergeScroll(resultView, [
      { view: oursView, segments: () => alignmentSegments(resultView.state, oursView.state.doc, 'ours') },
      { view: theirsView, segments: () => alignmentSegments(resultView.state, theirsView.state.doc, 'theirs') },
    ]);
    const views = [oursView, resultView, theirsView];
    for (const view of views) view.scrollDOM.classList.add(SCROLL_AREA_CLASS);
    const redraw = () => scheduler.schedule();
    for (const view of views) view.scrollDOM.addEventListener('scroll', redraw, { passive: true });
    const resizeObserver = typeof ResizeObserver === 'function' ? new ResizeObserver(redraw) : null;
    if (gridReference.current) resizeObserver?.observe(gridReference.current);

    let mounted = true;
    void loadFileLanguage(path).then((support) => {
      if (!mounted) return;
      for (const view of views) view.dispatch({ effects: language.reconfigure(support) });
    });

    return () => {
      mounted = false;
      scheduler.cancel();
      scheduleReference.current = () => undefined;
      resizeObserver?.disconnect();
      for (const view of views) view.scrollDOM.removeEventListener('scroll', redraw);
      stopScrollSync();
      panesReference.current = null;
      panes = null;
      for (const view of views) view.destroy();
    };
  }, [path, merge, ours, theirs, labels.ours, labels.theirs]);

  // New ribbons and arrows (a conflict decided, the active one moved) are positioned on the next frame.
  useLayoutEffect(() => {
    scheduleReference.current();
  }, [connectors]);

  const runAction = useCallback((action: ResolverAction, index?: number) => {
    const result = panesReference.current?.result;
    if (!result) return;
    const target = index ?? getActiveHunk(result.state);
    if (target === null) return;
    result.dispatch(applyHunkAction(result.state, target, action));
    setConfirmingUnresolved(false);
  }, []);

  const activate = useCallback((index: number) => {
    const result = panesReference.current?.result;
    if (!result) return;
    result.dispatch({ effects: setActiveHunkEffect.of(index) });
  }, []);

  const navigate = useCallback((direction: 1 | -1) => {
    const result = panesReference.current?.result;
    if (!result) return;
    const hunks = getMergeHunks(result.state);
    const target = nextConflictIndex(hunks, getActiveHunk(result.state), direction);
    if (target === null) return;
    result.dispatch({
      effects: [setActiveHunkEffect.of(target), EditorView.scrollIntoView(hunks[target].from, { y: 'center' })],
    });
  }, []);

  const save = async () => {
    const result = panesReference.current?.result;
    if (!result) return;
    setConfirmingUnresolved(false);
    setSaving(true);
    try {
      await onSave(result.state.doc.toString());
    } catch {
      // The parent surfaces a resolve failure in its error region, so there is nothing to display
      // here — the editor only needs to re-enable its controls (via `finally` below) so the author
      // can retry or adjust the merge. Awaiting still matters: it keeps the Save button disabled until
      // the resolve network call settles, whether it succeeds or fails.
    } finally {
      setSaving(false);
    }
  };

  const handleSave = () => {
    if (status.unresolved > 0) {
      setConfirmingUnresolved(true);
      return;
    }
    void save();
  };

  const noAction = saving ? 'The merge is being saved' : (status.hasActive ? null : 'There is no conflict to act on');
  const noNavigation = status.unresolved === 0 && 'No conflict is left to decide';
  // Resolving the last conflict (by hand or from a button) makes the warning moot.
  const showUnresolvedWarning = confirmingUnresolved && status.unresolved > 0;

  return (
    // Fills whatever height the panel gives it; only the panes scroll, inside themselves.
    <div className="flex min-h-0 flex-1 flex-col gap-2">
      <div
        role="toolbar"
        aria-label="Conflict resolution"
        className="flex shrink-0 flex-wrap items-center gap-1 rounded-md border bg-muted/40 p-1 text-sm"
      >
        {/* Opens the row by saying what every button in it acts on. */}
        <span className="min-w-[6.5rem] px-1 font-medium tabular-nums">
          {status.activeConflictNumber === null
            ? `${plural(status.conflictTotal, 'conflict')}`
            : `Conflict ${status.activeConflictNumber} of ${status.conflictTotal}`}
        </span>
        <IconButton
          size="toolbar"
          variant="outline"
          label="Previous conflict"
          tooltip="Previous unresolved conflict"
          icon={<ChevronUp />}
          disabledReason={noNavigation}
          onClick={() => navigate(-1)}
        />
        <IconButton
          size="toolbar"
          variant="outline"
          label="Next conflict"
          tooltip="Next unresolved conflict"
          icon={<ChevronDown />}
          disabledReason={noNavigation}
          onClick={() => navigate(1)}
        />
        <span className="mx-0.5 h-5 w-px bg-border" aria-hidden="true" />
        {TOOLBAR_ACTIONS.map(({ action, icon: Icon, label, title }) => (
          <Button
            key={action}
            size="toolbar"
            variant="outline"
            icon={<Icon />}
            tooltip={title(labels)}
            disabledReason={noAction}
            onClick={() => runAction(action)}
          >
            {label(labels)}
          </Button>
        ))}
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              size="toolbar"
              variant="outline"
              icon={<Combine />}
              opens="menu"
              tooltip="Keep both versions of the conflict, one after the other"
              disabledReason={noAction}
            >
              Keep both
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start">
            {KEEP_BOTH_ACTIONS.map(({ action, label }) => (
              <DropdownMenuItem key={action} onSelect={() => runAction(action)}>
                {label(labels)}
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
        <IconButton
          size="toolbar"
          variant="outline"
          label="Reset"
          tooltip="Put back the text the conflict started with and mark it unresolved again"
          icon={<RotateCcw />}
          disabledReason={noAction}
          onClick={() => runAction('reset')}
        />
      </div>

      <div
        ref={gridReference}
        className="grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)_auto_minmax(0,1fr)] grid-rows-[auto_minmax(0,1fr)] gap-y-1"
      >
        <h3 className="text-xs font-semibold text-foreground">
          {labels.ours} <span className="font-normal text-muted-foreground">· read-only</span>
        </h3>
        <span aria-hidden="true" />
        <h3 className="text-xs font-semibold text-foreground">
          Result <span className="font-normal text-muted-foreground">· editable, saved as the file</span>
        </h3>
        <span aria-hidden="true" />
        <h3 className="text-xs font-semibold text-foreground">
          {labels.theirs} <span className="font-normal text-muted-foreground">· read-only</span>
        </h3>
        <div ref={oursReference} className="min-h-40 min-w-0 overflow-hidden rounded-md border" />
        <MergeConnectorGutter
          side="left"
          hunks={connectors}
          take={{ sideName: labels.oursShort, sideHeading: labels.ours, onTake: (index) => runAction('ours', index) }}
          containerRef={leftGutterReference}
          onActivate={activate}
        />
        <div ref={resultReference} className="min-h-40 min-w-0 overflow-hidden rounded-md border border-primary/60" />
        <MergeConnectorGutter
          side="right"
          hunks={connectors}
          take={{ sideName: labels.theirsShort, sideHeading: labels.theirs, onTake: (index) => runAction('theirs', index) }}
          containerRef={rightGutterReference}
          onActivate={activate}
        />
        <div ref={theirsReference} className="min-h-40 min-w-0 overflow-hidden rounded-md border" />
      </div>

      {showUnresolvedWarning && (
        <div role="alert" className="flex flex-wrap items-center gap-2 rounded-md border border-[hsl(var(--warning-border))] bg-[hsl(var(--warning-bg))] p-2 text-sm text-[hsl(var(--warning))]">
          <span className="flex-1">
            {status.unresolved === 1 ? '1 conflict is' : `${status.unresolved} conflicts are`} still unresolved. Saving
            keeps exactly what the result pane shows for {status.unresolved === 1 ? 'it' : 'them'} — the base text,
            unless you edited it.
          </span>
          <Button size="toolbar" variant="outline" onClick={() => setConfirmingUnresolved(false)}>
            Keep resolving
          </Button>
          <Button size="toolbar" onClick={() => void save()}>
            Save anyway
          </Button>
        </div>
      )}

      <div className="flex items-center justify-end gap-2">
        <p className="mr-auto text-xs text-muted-foreground">
          <span className="font-medium text-foreground" aria-live="polite">
            {remainingText(status)}
          </span>
          {status.unresolved > 0 && !showUnresolvedWarning && (
            <> · Saving with unresolved conflicts asks for confirmation first.</>
          )}
        </p>
        <Button
          size="toolbar"
          variant="outline"
          tooltip="Close the merge editor without saving"
          disabledReason={saving && 'The merge is being saved'}
          onClick={onCancel}
        >
          Cancel
        </Button>
        <Button
          size="toolbar"
          icon={<Save />}
          tooltip="Save the result pane as this file's merged version"
          busy={saving}
          disabledReason={showUnresolvedWarning && 'Answer the question above first'}
          onClick={handleSave}
        >
          {saving ? 'Saving…' : 'Save merge'}
        </Button>
      </div>
    </div>
  );
}

/**
 * Loads one conflicting file's three-way stages and renders the resolver once they arrive. Kept as
 * its own component (rather than inline in the panel) so each conflicting file's editor mounts and
 * tears down independently of the others.
 */
export function ConflictMergeEditor({
  projectId,
  path,
  sideLabels = DEFAULT_CONFLICT_SIDE_LABELS,
  onDirtyChange,
  onSave,
  onCancel,
}: ConflictMergeEditorProperties) {
  const [stages, setStages] = useState<ConflictStagesDto | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError(null);
    getConflictStages(projectId, path)
      .then((result) => {
        if (!active) return;
        setStages(result);
      })
      .catch(() => {
        if (!active) return;
        setError("Couldn't load this file's conflicting versions.");
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [projectId, path]);

  // Computed once per loaded stages; the resolver's panes are rebuilt only when this changes. The
  // panes count every line break as one character, so the merge is made from texts that do too.
  const texts = useMemo(() => {
    if (!stages || stages.isBinary || stages.ours === null || stages.theirs === null) return null;
    const sources: LineEndingSources = { base: stages.base, ours: stages.ours, theirs: stages.theirs };
    const ours = withUnixLineEndings(sources.ours);
    const theirs = withUnixLineEndings(sources.theirs);
    const base = sources.base === null ? null : withUnixLineEndings(sources.base);
    return { sources, ours, theirs, merge: computeThreeWayMerge(base, ours, theirs) };
  }, [stages]);

  if (loading) {
    return (
      <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
        <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
        Loading merge editor…
      </p>
    );
  }

  if (error) {
    return <GitDialogError message={error} />;
  }

  if (!stages) return null;

  if (stages.isBinary) {
    return (
      <p className="text-sm text-muted-foreground">
        This is a binary file — use one side for the whole file instead.
      </p>
    );
  }

  // A null `ours`/`theirs` means that side deleted the file (a modify/delete conflict), which has no
  // line-level merge: like a binary conflict it falls back to the panel's whole-file actions.
  if (texts === null) {
    return (
      <p className="text-sm text-muted-foreground">
        This file was modified on one side and deleted on the other — use one side for the whole file instead.
      </p>
    );
  }

  return (
    <ThreePaneResolver
      path={path}
      merge={texts.merge}
      ours={texts.ours}
      theirs={texts.theirs}
      labels={sideLabels}
      onDirtyChange={onDirtyChange}
      onSave={(mergedContent) => onSave(restoreLineEndings(mergedContent, texts.sources), stages.version)}
      onCancel={onCancel}
    />
  );
}
