'use client';

import { useCallback, useMemo } from 'react';
import type { SuggestionsInView } from '@/lib/codemirror/suggestion-decorations';
import type { SuggestionDecider } from '@/lib/codemirror/suggestion-widgets';
import { changeOf } from '@/lib/review/suggestion-diff';
import type { UseReviewItemsResult } from './use-review-items';
import type { SuggestionDecisions } from './use-suggestion-accept';

/** Editor states by the server's word for them. */
const EDITOR_STATES = { OPEN: 'open', ACCEPTING: 'accepting', OUTDATED: 'outdated' } as const;

const NO_SUGGESTIONS: SuggestionsInView = { suggestions: [], canDecide: false };

/**
 * Prepares the open document's suggestions for the editor, and answers the ticks and crosses pressed
 * in it with the same actions the rail uses.
 *
 * @param items - The document's review threads and where they stand.
 * @param decisions - The project's suggestion actions.
 * @param canDecide - Whether the person may accept and reject.
 * @returns What the editor shows and who handles a decision made there.
 */
export function useEditorSuggestions(
  { threads, ranges }: Pick<UseReviewItemsResult, 'threads' | 'ranges'>,
  { accept, reject }: Pick<SuggestionDecisions, 'accept' | 'reject'>,
  canDecide: boolean,
): { suggestions: SuggestionsInView; decideSuggestion: SuggestionDecider } {
  const byId = useMemo(() => new Map(threads.flatMap(({ root }) => (root.suggestion ? [[root.id, root.suggestion] as const] : []))), [threads]);

  const suggestions = useMemo(() => {
    // Without suggestions the value stays the same however the comments move, so the editor is left alone.
    if (byId.size === 0) return NO_SUGGESTIONS;
    return {
      canDecide,
      suggestions: ranges.flatMap(({ id, from, to }) => {
        const suggestion = byId.get(id);
        if (suggestion === undefined) return [];
        const { updatedAt, author, outcome } = suggestion;
        return [{ id, version: updatedAt, from, to, change: changeOf(suggestion), author: author.displayName, state: EDITOR_STATES[outcome] }];
      }),
    };
  }, [ranges, byId, canDecide]);

  const decideSuggestion = useCallback<SuggestionDecider>(
    (id, decision) => {
      const suggestion = byId.get(id);
      if (suggestion === undefined) return;
      void (decision === 'accept' ? accept([suggestion]) : reject([suggestion]));
    },
    [byId, accept, reject],
  );

  return { suggestions, decideSuggestion };
}
