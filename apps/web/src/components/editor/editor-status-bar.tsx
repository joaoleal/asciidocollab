import type * as Y from 'yjs';
import { useUnsentState } from '@/hooks/use-unsent-text';

/** Whether the collaboration server has everything typed: yes, on its way, or not while there is no connection. */
type EditorSaveState = 'saved' | 'saving' | 'unsaved';

const STATE_LABELS: Record<EditorSaveState, string> = {
  saved:   'Saved',
  saving:  'Saving…',
  unsaved: 'Unsaved',
};

const STATE_CLASSES: Record<EditorSaveState, string> = {
  saving:  'text-muted-foreground',
  unsaved: 'text-[hsl(var(--warning))]',
  saved:   'text-[hsl(var(--success))]',
};

interface EditorStatusBarProperties {
  line: number;
  col: number;
  totalLines: number;
  /** The collaborative document being edited, whose text the collaboration server saves. */
  document?: Y.Doc | null;
  /** Live word count; omitted ⇒ not shown, as for a file that is not prose. */
  wordCount?: number;
  /** Estimated reading time in minutes; omitted ⇒ not shown. */
  readingTimeMin?: number;
  /** Grammar status readout (on-device indicator + per-category counts); omitted ⇒ not shown. */
  grammarStatus?: React.ReactNode;
}

/** A count with its noun, singular for exactly one: "1 line", "2 lines". */
function counted(count: number, noun: string): string {
  return `${count} ${count === 1 ? noun : `${noun}s`}`;
}

/** Compact status bar showing cursor position, document metrics, and save state. */
export function EditorStatusBar({
  line, col, totalLines, document, wordCount, readingTimeMin, grammarStatus,
}: EditorStatusBarProperties) {
  const unsent = useUnsentState(document);
  const unsentState: EditorSaveState = unsent === 'sending' ? 'saving' : 'unsaved';
  const saveState = unsent === null ? 'saved' : unsentState;
  return (
    // A narrow editor puts whole items on a second line. No item breaks in the middle or is cut off.
    <div
      data-testid="editor-status-bar"
      className="flex flex-wrap items-center gap-x-3 px-3 py-1 text-xs text-muted-foreground border-t bg-background select-none"
    >
      {/* Every item draws a divider before it. The outer box hides the one that starts a line. */}
      <div className="min-w-0 overflow-hidden">
        <div className="-ml-3 flex flex-wrap *:whitespace-nowrap *:border-l *:px-3">
          <span>Ln {line}, Col {col}</span>
          <span data-testid="editor-line-count">{counted(totalLines, 'line')}</span>
          {wordCount !== undefined && <span data-testid="editor-word-count">{counted(wordCount, 'word')}</span>}
          {readingTimeMin !== undefined && <span data-testid="editor-reading-time">{readingTimeMin} min read</span>}
        </div>
      </div>
      <div className="ml-auto flex flex-wrap items-center gap-x-3">
        {grammarStatus}
        <span className={STATE_CLASSES[saveState]}>{STATE_LABELS[saveState]}</span>
      </div>
    </div>
  );
}
