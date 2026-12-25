'use client';

import { Button } from '@/components/ui/button';
import type { RenameSymbolResult } from '@/lib/api/projects';

/** Props for {@link EditorSymbolRename}. */
interface EditorSymbolRenameProperties {
  /** The current symbol name (the rename source). */
  name: string;
  /** The desired new name. */
  newName: string;
  /** Whether a find or rename is in flight. */
  loading: boolean;
  /** The outcome of the last rename, or `null` before one runs. */
  result: RenameSymbolResult | null;
  // Updates the desired new name.
  onNewNameChange: (newName: string) => void;
  // Submits the rename.
  onRename: () => void;
}

/** Builds the human-readable summary of a completed rename. */
function summarize(result: RenameSymbolResult): string {
  const { warnings } = result;
  if (result.rewrittenFiles === 0) {
    return warnings.length > 0
      ? 'The rename could not be completed:'
      : 'Nothing was renamed: there was no place to change.';
  }
  const files = `${result.rewrittenFiles} file${result.rewrittenFiles === 1 ? '' : 's'}`;
  const occurrences = `${result.updatedReferences} occurrence${result.updatedReferences === 1 ? '' : 's'}`;
  const left = warnings.length > 0 ? ' Some places need a look:' : '';
  return `Renamed across ${files} (${occurrences}).${left}`;
}

/** What still keeps the rename from running, or null when nothing does. */
function describeBlockedRename(name: string, newName: string): string | null {
  if (name === '') return 'Enter the symbol to rename first';
  if (newName === '') return 'Enter the new name first';
  return name === newName ? 'The new name is the same as the current one' : null;
}

/**
 * Rename section of the symbol-refactor dialog: the new-name input,
 * the Rename button, and the result summary. Purely presentational; gating to
 * editors/owners and the network call live in the container.
 */
export function EditorSymbolRename({
  name,
  newName,
  loading,
  result,
  onNewNameChange,
  onRename,
}: EditorSymbolRenameProperties) {
  const blockedBy = describeBlockedRename(name.trim(), newName.trim());
  return (
    <>
      <div className="flex shrink-0 items-center gap-2">
        <input
          type="text"
          aria-label="New name"
          placeholder="rename to…"
          value={newName}
          onChange={(event) => onNewNameChange(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && blockedBy === null) onRename();
          }}
          className="min-w-0 flex-1 h-9 rounded-md border border-input bg-background px-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        />
        <Button onClick={onRename} busy={loading} disabledReason={blockedBy}>
          Rename
        </Button>
      </div>

      {/* Always on the page, so that a screen reader hears the outcome when it appears. */}
      <p role="status" className={result ? 'text-sm text-muted-foreground' : 'sr-only'}>
        {result && summarize(result)}
      </p>
      {result && result.warnings.length > 0 && (
        <ul aria-label="Places that need a look" className="-mt-2 shrink-0 list-disc space-y-1 pl-5 text-sm [overflow-wrap:anywhere]">
          {result.warnings.map((warning) => (
            <li key={warning}>{warning}</li>
          ))}
        </ul>
      )}
    </>
  );
}
