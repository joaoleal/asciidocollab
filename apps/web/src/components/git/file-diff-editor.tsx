'use client';

/**
 * One changed file's diff, drawn by CodeMirror from the file's two full texts — not a patch with
 * coloured lines. Both layouts keep the editor's own syntax highlighting (the AsciiDoc language,
 * heading ramp and decorations for an AsciiDoc file; the matching `@codemirror/language-data`
 * language for anything else; plain text otherwise):
 *
 * - `split` — `@codemirror/merge`'s `MergeView`: the old text left, the new right, unchanged lines
 *   aligned and both in ONE scroll container, so they always scroll together.
 * - `unified` — one pane with `unifiedMergeView`: removed text shown with the added text, a change
 *   confined to a few words drawn inline within the line (`allowInlineDiffs`), each side styled
 *   differently.
 *
 * Read-only, with long unchanged stretches collapsed. A binary file, or one over the server's size
 * cap, gets a placeholder rather than a diff. With `focus`, the given line is revealed (expanded out of
 * any collapsed stretch), marked and centred — how a blame entry points at its line.
 */
import { useEffect, useRef, useState } from 'react';
import { EditorState, type Extension } from '@codemirror/state';
import { EditorView, lineNumbers } from '@codemirror/view';
import { MergeView, unifiedMergeView } from '@codemirror/merge';
import type { FileDiffDto } from '@asciidocollab/shared';
import { fileHighlightingExtensions, loadFileLanguage } from '@/lib/codemirror/file-language';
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

/**
 * Draws one file's diff in the chosen layout. The view is rebuilt whenever the file, the layout or
 * the focused line changes; the file's language is loaded once per path (lazily, for a non-AsciiDoc
 * type) before the first build.
 */
export function FileDiffEditor({ diff, mode, focus }: FileDiffEditorProperties) {
  const containerReference = useRef<HTMLDivElement>(null);
  const [language, setLanguage] = useState<{ path: string; extension: Extension } | null>(null);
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
      EditorState.readOnly.of(true),
      EditorView.editable.of(false),
    ];

    let target: EditorView;
    let destroy: () => void;
    if (mode === 'split') {
      const merge = new MergeView({
        a: { doc: diff.oldContent, extensions },
        b: { doc: diff.newContent, extensions },
        parent,
        highlightChanges: true,
        gutter: true,
        collapseUnchanged: DIFF_COLLAPSE,
      });
      target = merge.b;
      destroy = () => merge.destroy();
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
            }),
          ],
        }),
      });
      target = view;
      destroy = () => view.destroy();
    }

    if (focusLine !== undefined) {
      revealDiffLine(target, locateLine(diff.newContent, focusText, focusLine));
    }
    return destroy;
  }, [diff, mode, language, placeholder, focusLine, focusText]);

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
    </div>
  );
}
