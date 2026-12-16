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
 * On save, the result pane's text becomes the caller's `mergedContent`; this component never calls
 * `resolve` itself, so the panel decides what resolution that content is saved under.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Compartment, EditorState, type Extension } from '@codemirror/state';
import { EditorView, keymap, lineNumbers, highlightActiveLine } from '@codemirror/view';
import { defaultKeymap, history, historyKeymap } from '@codemirror/commands';
import { ChevronDown, ChevronUp } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { getConflictStages } from '@/lib/api/git';
import { computeThreeWayMerge, nextConflictIndex, type ThreeWayMerge } from '@/lib/git/three-way-merge';
import { fileHighlightingExtensions, loadFileLanguage } from '@/lib/codemirror/file-language';
import {
  alignmentSegments,
  applyHunkAction,
  getActiveHunk,
  getMergeHunks,
  mergeResultExtension,
  mergeSideExtension,
  setActiveHunkEffect,
  setSideHunksEffect,
  sideHunksFor,
  unresolvedConflictCount,
  type ResolverAction,
} from '@/lib/codemirror/merge-resolution';
import { syncMergeScroll } from '@/lib/codemirror/merge-scroll-sync';
import type { ConflictStagesDto } from '@asciidocollab/shared';

/** Pane name used when the caller has no branch-specific label for "ours". */
const DEFAULT_OURS_LABEL = 'Ours (current)';
/** Pane name used when the caller has no branch-specific label for "theirs". */
const DEFAULT_THEIRS_LABEL = 'Theirs (incoming)';

/** Props for {@link ConflictMergeEditor}. */
export interface ConflictMergeEditorProperties {
  /** The project the conflicting file belongs to. */
  projectId: string;
  /** The conflicting file's project-relative path; its extension picks the syntax highlighting. */
  path: string;
  /** Heading for the left ("ours") pane, e.g. the local branch name. */
  oursLabel?: string;
  /** Heading for the right ("theirs") pane, e.g. the incoming branch name. */
  theirsLabel?: string;
  /**
   * Called with the result pane's full text once Save is clicked (and, with conflicts still
   * unresolved, confirmed).
   *
   * @param mergedContent - The final merged text.
   */
  onSave: (mergedContent: string) => void | Promise<void>;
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

/** The toolbar's per-conflict actions, in display order. */
const TOOLBAR_ACTIONS: ReadonlyArray<{ action: ResolverAction; label: string; title: string }> = [
  { action: 'ours', label: 'Accept left', title: 'Replace the conflict with the left version' },
  { action: 'theirs', label: 'Accept right', title: 'Replace the conflict with the right version' },
  { action: 'ours-then-theirs', label: 'Left then right', title: 'Keep both versions, left first' },
  { action: 'theirs-then-ours', label: 'Right then left', title: 'Keep both versions, right first' },
  { action: 'ignore', label: 'Ignore', title: 'Keep the result as it is and mark the conflict resolved' },
];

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
  oursLabel: string;
  theirsLabel: string;
  onSave: (mergedContent: string) => void | Promise<void>;
  onCancel: () => void;
}

function ThreePaneResolver({ path, merge, ours, theirs, oursLabel, theirsLabel, onSave, onCancel }: ThreePaneResolverProperties) {
  const oursReference = useRef<HTMLDivElement>(null);
  const resultReference = useRef<HTMLDivElement>(null);
  const theirsReference = useRef<HTMLDivElement>(null);
  const panesReference = useRef<Panes | null>(null);
  const [status, setStatus] = useState<ResolverStatus>(EMPTY_STATUS);
  const [saving, setSaving] = useState(false);
  const [confirmingUnresolved, setConfirmingUnresolved] = useState(false);

  useEffect(() => {
    if (!oursReference.current || !resultReference.current || !theirsReference.current) return;
    const language = new Compartment();
    const oursView = new EditorView({
      parent: oursReference.current,
      state: EditorState.create({
        doc: ours,
        extensions: [paneExtensions(path, language, `${oursLabel} (ours, read-only)`), READ_ONLY, mergeSideExtension()],
      }),
    });
    const theirsView = new EditorView({
      parent: theirsReference.current,
      state: EditorState.create({
        doc: theirs,
        extensions: [paneExtensions(path, language, `${theirsLabel} (theirs, read-only)`), READ_ONLY, mergeSideExtension()],
      }),
    });
    const pushToSides = (state: EditorState) => {
      oursView.dispatch({ effects: setSideHunksEffect.of(sideHunksFor(state, 'ours')) });
      theirsView.dispatch({ effects: setSideHunksEffect.of(sideHunksFor(state, 'theirs')) });
      setStatus(readStatus(state));
    };
    const resultView = new EditorView({
      parent: resultReference.current,
      state: EditorState.create({
        doc: merge.result,
        extensions: [
          paneExtensions(path, language, 'Result (editable)'),
          history(),
          keymap.of([...defaultKeymap, ...historyKeymap]),
          highlightActiveLine(),
          mergeResultExtension(merge.hunks),
          EditorView.updateListener.of((update) => {
            if (update.transactions.length > 0) pushToSides(update.state);
          }),
        ],
      }),
    });
    pushToSides(resultView.state);
    panesReference.current = { ours: oursView, result: resultView, theirs: theirsView };

    const stopScrollSync = syncMergeScroll(resultView, [
      { view: oursView, segments: () => alignmentSegments(resultView.state, oursView.state.doc, 'ours') },
      { view: theirsView, segments: () => alignmentSegments(resultView.state, theirsView.state.doc, 'theirs') },
    ]);

    let mounted = true;
    void loadFileLanguage(path).then((support) => {
      if (!mounted) return;
      for (const view of [oursView, resultView, theirsView]) view.dispatch({ effects: language.reconfigure(support) });
    });

    return () => {
      mounted = false;
      stopScrollSync();
      panesReference.current = null;
      for (const view of [oursView, resultView, theirsView]) view.destroy();
    };
  }, [path, merge, ours, theirs, oursLabel, theirsLabel]);

  const runAction = useCallback((action: ResolverAction) => {
    const result = panesReference.current?.result;
    if (!result) return;
    const active = getActiveHunk(result.state);
    if (active === null) return;
    result.dispatch(applyHunkAction(result.state, active, action));
    setConfirmingUnresolved(false);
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
      // The parent surfaces a resolve failure as a per-file message beside this editor, so there is
      // nothing to display here — the editor only needs to re-enable its controls (via `finally`
      // below) so the author can retry or adjust the merge. Awaiting still matters: it keeps the
      // Save button disabled until the resolve network call settles, whether it succeeds or fails.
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

  const actionsDisabled = saving || !status.hasActive;
  // Resolving the last conflict (by hand or from a button) makes the warning moot.
  const showUnresolvedWarning = confirmingUnresolved && status.unresolved > 0;

  return (
    // Fills whatever height the panel gives it; only the panes scroll, inside themselves.
    <div className="mt-2 flex min-h-0 flex-1 flex-col gap-2 rounded-md border p-2">
      <div
        role="toolbar"
        aria-label="Conflict resolution"
        className="flex flex-wrap items-center gap-2 border-b pb-2 text-sm"
      >
        <span className="font-medium" aria-live="polite">
          {remainingText(status)}
        </span>
        {status.activeConflictNumber !== null && (
          <span className="text-muted-foreground">
            Conflict {status.activeConflictNumber} of {status.conflictTotal}
          </span>
        )}
        <Button
          type="button"
          variant="outline"
          size="sm"
          aria-label="Previous conflict"
          title="Previous unresolved conflict"
          disabled={status.unresolved === 0}
          onClick={() => navigate(-1)}
        >
          <ChevronUp className="h-4 w-4" aria-hidden="true" />
        </Button>
        <Button
          type="button"
          variant="outline"
          size="sm"
          aria-label="Next conflict"
          title="Next unresolved conflict"
          disabled={status.unresolved === 0}
          onClick={() => navigate(1)}
        >
          <ChevronDown className="h-4 w-4" aria-hidden="true" />
        </Button>
        <span className="mx-1 h-5 w-px bg-border" aria-hidden="true" />
        {TOOLBAR_ACTIONS.map(({ action, label, title }) => (
          <Button
            key={action}
            type="button"
            variant="ghost"
            size="sm"
            title={title}
            disabled={actionsDisabled}
            onClick={() => runAction(action)}
          >
            {label}
          </Button>
        ))}
      </div>

      <div className="grid min-h-0 flex-1 grid-cols-3 grid-rows-[auto_minmax(0,1fr)] gap-2">
        <h3 className="truncate text-xs font-semibold text-muted-foreground" title={oursLabel}>
          {oursLabel} <span className="font-normal">· read-only</span>
        </h3>
        <h3 className="truncate text-xs font-semibold text-muted-foreground">
          Result <span className="font-normal">· editable — saved as the merged file</span>
        </h3>
        <h3 className="truncate text-xs font-semibold text-muted-foreground" title={theirsLabel}>
          {theirsLabel} <span className="font-normal">· read-only</span>
        </h3>
        <div ref={oursReference} className="min-h-40 min-w-0 overflow-hidden rounded border" />
        <div ref={resultReference} className="min-h-40 min-w-0 overflow-hidden rounded border border-primary/50" />
        <div ref={theirsReference} className="min-h-40 min-w-0 overflow-hidden rounded border" />
      </div>

      {showUnresolvedWarning && (
        <div role="alert" className="flex flex-wrap items-center gap-2 rounded-md border border-[hsl(var(--warning-border))] bg-[hsl(var(--warning-bg))] p-2 text-sm text-[hsl(var(--warning))]">
          <span className="flex-1">
            {status.unresolved === 1 ? '1 conflict is' : `${status.unresolved} conflicts are`} still unresolved. Saving
            keeps exactly what the result pane shows for {status.unresolved === 1 ? 'it' : 'them'} — the base text,
            unless you edited it.
          </span>
          <Button type="button" variant="outline" size="sm" onClick={() => setConfirmingUnresolved(false)}>
            Keep resolving
          </Button>
          <Button type="button" size="sm" onClick={() => void save()}>
            Save anyway
          </Button>
        </div>
      )}

      <div className="flex items-center justify-end gap-2">
        {status.unresolved > 0 && !showUnresolvedWarning && (
          <span className="mr-auto text-xs text-muted-foreground">
            Saving with unresolved conflicts asks for confirmation first.
          </span>
        )}
        <Button type="button" variant="outline" size="sm" onClick={onCancel} disabled={saving}>
          Cancel
        </Button>
        <Button type="button" size="sm" onClick={handleSave} disabled={saving || showUnresolvedWarning}>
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
  oursLabel = DEFAULT_OURS_LABEL,
  theirsLabel = DEFAULT_THEIRS_LABEL,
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

  // Computed once per loaded stages; the resolver's panes are rebuilt only when this changes.
  const merge = useMemo(() => {
    if (!stages || stages.isBinary || stages.ours === null || stages.theirs === null) return null;
    return computeThreeWayMerge(stages.base, stages.ours, stages.theirs);
  }, [stages]);

  if (loading) {
    return <p className="mt-2 text-sm text-muted-foreground">Loading merge editor…</p>;
  }

  if (error) {
    return (
      <div role="alert" className="mt-2 rounded-md bg-destructive/10 p-2 text-sm text-destructive">
        {error}
      </div>
    );
  }

  if (!stages) return null;

  if (stages.isBinary) {
    return (
      <p className="mt-2 text-sm text-muted-foreground">
        This is a binary file — use Keep ours or Take theirs above.
      </p>
    );
  }

  // A null `ours`/`theirs` means that side deleted the file (a modify/delete conflict), which has no
  // line-level merge: like a binary conflict it falls back to the panel's whole-file actions.
  if (stages.ours === null || stages.theirs === null || !merge) {
    return (
      <p className="mt-2 text-sm text-muted-foreground">
        This file was modified on one side and deleted on the other — use Keep ours or Take theirs above.
      </p>
    );
  }

  return (
    <ThreePaneResolver
      path={path}
      merge={merge}
      ours={stages.ours}
      theirs={stages.theirs}
      oursLabel={oursLabel}
      theirsLabel={theirsLabel}
      onSave={onSave}
      onCancel={onCancel}
    />
  );
}
