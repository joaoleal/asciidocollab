'use client';

import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { Undo2, X } from 'lucide-react';
import type { DecisionNotice, SuggestionDecisions } from '@/hooks/use-suggestion-accept';
import { Button, IconButton } from '@/components/ui/button';

interface DecisionsContextValue extends SuggestionDecisions {
  /** Whether the person may accept and reject in this project. */
  canDecide: boolean;
  /** Shows the notice somewhere else than at the bottom of the page, until the returned function runs. */
  hostNotice: () => () => void;
}

const DecisionsContext = createContext<DecisionsContextValue | null>(null);

function plural(count: number, one: string): string {
  return `${count} ${one}${count === 1 ? '' : 's'}`;
}

function describe(notice: DecisionNotice): string {
  switch (notice.kind) {
    case 'accepted': {
      const parts = [`${plural(notice.applied, 'suggestion')} applied`];
      if (notice.outdated > 0) parts.push(`${notice.outdated} outdated because the text changed`);
      if (notice.skipped > 0) parts.push(`${notice.skipped} skipped because they changed or are gone`);
      if (notice.unreached > 0) parts.push(`${notice.unreached} still open because the document could not be reached; try again`);
      return `${parts.join(', ')}.`;
    }
    case 'rejected': {
      const skipped = notice.skipped > 0 ? `, ${notice.skipped} skipped because they changed or are gone` : '';
      return `${plural(notice.rejected, 'suggestion')} rejected${skipped}.`;
    }
    case 'undoing': {
      return `Undoing: ${notice.undone} of ${plural(notice.total, 'change')} taken back. Keep this page open until the rest is done.`;
    }
    case 'undone': {
      const left = notice.left > 0 ? `, ${notice.left} left because the text changed since` : '';
      return `${plural(notice.undone, 'change')} taken back${left}.`;
    }
  }
}

/** What the last decision did, with Undo while it is offered. */
function NoticeContent({ decisions }: { decisions: SuggestionDecisions }) {
  const { notice, canUndo, busy, undo, dismiss } = decisions;
  if (notice === null) return null;
  return (
    <div data-testid="suggestion-notice" className="flex items-center gap-2 rounded-md border bg-popover px-3 py-2 text-sm text-popover-foreground shadow-md">
      <span className="min-w-0">
        {describe(notice)}
        {notice.error !== null && <span className="text-destructive"> Not everything was sent: {notice.error}</span>}
      </span>
      {(canUndo || notice.kind === 'undoing') && (
        <Button size="compact" variant="outline" icon={<Undo2 />} busy={busy} data-testid="suggestion-undo" onClick={() => void undo()}>
          Undo
        </Button>
      )}
      {/* Every other decision waits for an undo, so what says why stays. */}
      {notice.kind !== 'undoing' && <IconButton size="compact" variant="ghost" label="Close notice" icon={<X />} onClick={dismiss} />}
    </div>
  );
}

/** Props of the provider. */
interface SuggestionDecisionsProviderProperties {
  /** The project's one set of decision actions, from `useSuggestionAccept`. */
  decisions: SuggestionDecisions;
  /** Whether the person may accept and reject. */
  canDecide: boolean;
  /** The page. */
  children: ReactNode;
}

/**
 * Gives every place a suggestion shows (editor, rail, tray, project list) the same actions and one
 * notice, so an accept from any of them can be undone from the same button.
 *
 * @param props - The actions, whether the person may use them, and the page.
 * @returns The page with the notice at its bottom.
 */
export function SuggestionDecisionsProvider({ decisions, canDecide, children }: SuggestionDecisionsProviderProperties) {
  const [hosts, setHosts] = useState(0);
  const hostNotice = useCallback(() => {
    setHosts((count) => count + 1);
    return () => setHosts((count) => count - 1);
  }, []);
  const value = useMemo(() => ({ ...decisions, canDecide, hostNotice }), [decisions, canDecide, hostNotice]);
  return (
    <DecisionsContext.Provider value={value}>
      {children}
      <div aria-live="polite" className="fixed bottom-4 left-1/2 z-40 max-w-[calc(100vw-2rem)] -translate-x-1/2">
        {hosts === 0 && <NoticeContent decisions={decisions} />}
      </div>
    </DecisionsContext.Provider>
  );
}

/**
 * Reads the project's suggestion actions.
 *
 * @returns The actions, the last notice and whether the person may decide.
 * @throws {Error} Outside a {@link SuggestionDecisionsProvider}.
 */
export function useSuggestionDecisions(): DecisionsContextValue {
  const value = useContext(DecisionsContext);
  if (value === null) throw new Error('useSuggestionDecisions needs a SuggestionDecisionsProvider');
  return value;
}

/**
 * Shows the notice where it stands instead of at the bottom of the page. A dialog needs its own: it
 * makes the rest of the page unreachable, the notice's Undo included.
 *
 * @returns The notice, once there is one.
 */
export function HostedSuggestionNotice() {
  const decisions = useSuggestionDecisions();
  const { hostNotice } = decisions;
  useEffect(() => hostNotice(), [hostNotice]);
  return (
    <div aria-live="polite">
      <NoticeContent decisions={decisions} />
    </div>
  );
}
