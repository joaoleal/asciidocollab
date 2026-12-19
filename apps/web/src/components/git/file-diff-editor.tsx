'use client';

/**
 * One changed file's diff, drawn by CodeMirror from the file's two full texts — not a patch with
 * coloured lines. Both layouts keep the editor's own syntax highlighting (the AsciiDoc language,
 * heading ramp and decorations for an AsciiDoc file; the matching `@codemirror/language-data`
 * language for anything else; plain text otherwise):
 *
 * - `split` — `@codemirror/merge`'s `MergeView`: the old text left, the new right, unchanged lines
 *   aligned and both in ONE scroll container, so they always scroll together. Ribbons between the two
 *   join each change to its counterpart, as between the conflict resolver's panes.
 * - `unified` — one pane with `unifiedMergeView`: removed text shown with the added text, a change
 *   confined to a few words drawn inline within the line (`allowInlineDiffs`).
 *
 * Both mark the same words (`diffDocuments`) in the same colours (`diffTheme`) as the conflict
 * resolver, and wrap long lines, so neither side ever scrolls sideways away from the other. Read-only, with long unchanged stretches collapsed. A binary file, or one over the server's size
 * cap, gets a placeholder rather than a diff. With `focus`, the given line is revealed (expanded out of
 * any collapsed stretch), marked and centred — how a blame entry points at its line.
 */
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { EditorState, type Extension } from '@codemirror/state';
import { EditorView, lineNumbers } from '@codemirror/view';
import { MergeView, unifiedMergeView, type Chunk } from '@codemirror/merge';
import type { FileDiffDto } from '@asciidocollab/shared';
import { drawConnectorGutter, MergeConnectorGutter, type ConnectorHunk } from '@/components/git/merge-connector-gutter';
import { SCROLL_AREA_CLASS } from '@/components/ui/scroll-area';
import { diffTheme } from '@/lib/codemirror/diff-theme';
import { fileHighlightingExtensions, loadFileLanguage } from '@/lib/codemirror/file-language';
import { createFrameScheduler } from '@/lib/codemirror/merge-connectors';
import { diffDocuments } from '@/lib/git/word-diff';
import { DIFF_COLLAPSE, locateLine, revealDiffLine } from '@/lib/codemirror/diff-focus';
import type { DiffViewMode } from '@/hooks/use-diff-view-mode';

/** A line to reveal in the diff's new side. */
export interface DiffLineFocus {
  /** The 1-based line number the caller believes the line has. */
  lineNumber: number;
  /** The line's exact text, when known — the reliable key, since numbering may have shifted. */
  lineText?: string;
}

/** Props for {@link FileDiffEditor}. */
export interface FileDiffEditorProperties {
  /** The file's two texts and flags. */
  diff: FileDiffDto;
  /** The layout to draw. */
  mode: DiffViewMode;
  /** A line of the new side to reveal and mark, if any. */
  focus?: DiffLineFocus;
}

/** Styles the CodeMirror chrome to fill the panel and scroll inside it. */
const FILL_CLASSES =
  'h-full min-h-0 [&_.cm-mergeView]:h-full [&_.cm-editor]:h-full [&_.cm-mergeView_.cm-editor]:h-auto [&_.cm-scroller]:overflow-auto';

/** Placeholder text for a diff that cannot be drawn as lines. */
function placeholderFor(diff: FileDiffDto): string | null {
  if (diff.isBinary) return 'This is a binary file — there is no text diff to show.';
  if (diff.tooLarge) return 'This file is too large to show a diff for here.';
  return null;
}

/** How both layouts compare the two texts: the app's one word diff. */
const DIFF_CONFIG = { override: diffDocuments };

/** The ribbon for each changed stretch, coloured by what the change does. */
function toConnectors(chunks: readonly Chunk[]): ConnectorHunk[] {
  return chunks.map((chunk, index) => ({
    index,
    conflictNumber: null,
    tone: chunk.fromA === chunk.toA ? 'added' : (chunk.fromB === chunk.toB ? 'removed' : 'changed'),
    active: false,
    unresolved: false,
  }));
}

/** The ribbons between a side-by-side view's two panes: where they are drawn, and what asks for a redraw. */
interface Connectors {
  host: HTMLElement;
  hunks: ConnectorHunk[];
  redraw: () => void;
}

/**
 * Draws one file's diff in the chosen layout. The view is rebuilt whenever the file, the layout or
 * the focused line changes; the file's language is loaded once per path (lazily, for a non-AsciiDoc
 * type) before the first build.
 */
export function FileDiffEditor({ diff, mode, focus }: FileDiffEditorProperties) {
  const containerReference = useRef<HTMLDivElement>(null);
  const [language, setLanguage] = useState<{ path: string; extension: Extension } | null>(null);
  const gutterReference = useRef<HTMLDivElement>(null);
  const [connectors, setConnectors] = useState<Connectors | null>(null);
  const placeholder = placeholderFor(diff);
  const focusLine = focus?.lineNumber;
  const focusText = focus?.lineText;

  useEffect(() => {
    if (placeholder !== null) return;
    let active = true;
    void loadFileLanguage(diff.path).then((extension) => {
      if (active) setLanguage({ path: diff.path, extension });
    });
    return () => {
      active = false;
    };
  }, [diff.path, placeholder]);

  useEffect(() => {
    const parent = containerReference.current;
    if (placeholder !== null || !parent || language?.path !== diff.path) return;
    const extensions: Extension[] = [
      language.extension,
      ...fileHighlightingExtensions(diff.path),
      lineNumbers(),
      EditorView.lineWrapping,
      diffTheme,
      EditorState.readOnly.of(true),
      EditorView.editable.of(false),
    ];

    let target: EditorView;
    let destroy: () => void;
    if (mode === 'split') {
      // Filled in once the view exists; every layout change in a frame costs one redraw.
      let draw: () => void = () => undefined;
      const scheduler = createFrameScheduler(() => draw(), globalThis);
      const paneExtensions = [
        extensions,
        EditorView.updateListener.of((update) => {
          if (update.geometryChanged || update.viewportChanged || update.heightChanged) scheduler.schedule();
        }),
      ];
      const merge = new MergeView({
        a: { doc: diff.oldContent, extensions: paneExtensions },
        b: { doc: diff.newContent, extensions: paneExtensions },
        parent,
        highlightChanges: true,
        gutter: true,
        collapseUnchanged: DIFF_COLLAPSE,
        diffConfig: DIFF_CONFIG,
      });
      merge.dom.classList.add(SCROLL_AREA_CLASS);
      const { chunks } = merge;
      draw = () => {
        if (gutterReference.current === null) return;
        drawConnectorGutter(gutterReference.current, 'left', merge.a, merge.b, (index) => {
          const chunk = chunks[index];
          return { left: { from: chunk.fromA, to: chunk.toA }, right: { from: chunk.fromB, to: chunk.toB } };
        });
      };
      // The ribbons live between the two panes, inside their shared scroll container: they scroll with
      // the text and are redrawn only when the layout changes.
      const host = document.createElement('div');
      host.className = 'shrink-0';
      merge.a.dom.parentElement?.after(host);
      setConnectors({ host, hunks: toConnectors(chunks), redraw: () => scheduler.schedule() });
      target = merge.b;
      destroy = () => {
        scheduler.cancel();
        setConnectors(null);
        merge.destroy();
      };
    } else {
      const view = new EditorView({
        parent,
        state: EditorState.create({
          doc: diff.newContent,
          extensions: [
            ...extensions,
            unifiedMergeView({
              original: diff.oldContent,
              highlightChanges: true,
              gutter: true,
              mergeControls: false,
              allowInlineDiffs: true,
              collapseUnchanged: DIFF_COLLAPSE,
              diffConfig: DIFF_CONFIG,
            }),
          ],
        }),
      });
      view.scrollDOM.classList.add(SCROLL_AREA_CLASS);
      target = view;
      destroy = () => view.destroy();
    }

    if (focusLine !== undefined) {
      revealDiffLine(target, locateLine(diff.newContent, focusText, focusLine));
    }
    return destroy;
  }, [diff, mode, language, placeholder, focusLine, focusText]);

  // The ribbons' shapes are in the document only now; place them on the next frame.
  useLayoutEffect(() => connectors?.redraw(), [connectors]);

  if (placeholder !== null) {
    return (
      <div className="flex h-full items-center justify-center p-6 text-sm text-muted-foreground">{placeholder}</div>
    );
  }

  const unchanged = diff.oldContent === diff.newContent;
  return (
    <div className="flex h-full min-h-0 flex-col">
      {unchanged && (
        <p className="border-b px-3 py-1.5 text-xs text-muted-foreground">
          The contents are unchanged — only the file&apos;s path changed.
        </p>
      )}
      <div ref={containerReference} data-diff-mode={mode} className={`min-h-0 flex-1 ${FILL_CLASSES}`} />
      {connectors !== null &&
        createPortal(<MergeConnectorGutter side="left" hunks={connectors.hunks} containerRef={gutterReference} />, connectors.host)}
    </div>
  );
}
