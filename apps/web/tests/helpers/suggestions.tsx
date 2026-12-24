import type { ReactNode } from 'react';
import type { SuggestionDto } from '@asciidocollab/shared';
import { SuggestionDecisionsProvider } from '@/components/review/suggestion-decisions';
import { useSuggestionAccept } from '@/hooks/use-suggestion-accept';

/** Text of someone else, as the API marks it. */
export function untrusted(text: string): { untrusted: true; text: string } {
  return { untrusted: true, text };
}

/** An agent's open suggestion that replaces a word, unless told otherwise. */
export function suggestionDto(changes: Partial<SuggestionDto> = {}): SuggestionDto {
  return {
    id: 's1',
    proposal: { id: 'pr1', title: untrusted('Clearer words'), rationale: untrusted('Easier to read.') },
    grantId: 'g1',
    fileId: 'f1',
    filePath: 'docs/install.adoc',
    line: 7,
    op: 'REPLACE',
    outcome: 'OPEN',
    expected: untrusted('The old text'),
    text: untrusted('The new text'),
    image: null,
    rationale: null,
    author: { displayName: 'Writer', kind: 'agent' },
    actsFor: 'Eddie',
    askedBy: null,
    answersThreadId: null,
    createdAt: '2026-12-20T12:00:00.000Z',
    updatedAt: '2026-12-20T12:00:00.000Z',
    ...changes,
  };
}

/** The page around a suggestion: the real decision actions of project `p1`, over a mocked `fetch`. */
export function DecisionsPage({ canDecide = true, children }: { canDecide?: boolean; children: ReactNode }) {
  return (
    <SuggestionDecisionsProvider decisions={useSuggestionAccept('p1')} canDecide={canDecide}>
      {children}
    </SuggestionDecisionsProvider>
  );
}
