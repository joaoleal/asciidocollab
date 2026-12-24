'use client';

import { useMemo, useState } from 'react';
import { Check, X } from 'lucide-react';
import type { SuggestionDto } from '@asciidocollab/shared';
import { Button } from '@/components/ui/button';
import { Select, type SelectOption } from '@/components/ui/select';
import { useSuggestionDecisions } from './suggestion-decisions';

/** The scope that stands for everything the list shows. */
const EVERYTHING = 'all';

/** Properties for {@link SuggestionBulkBar}. */
export interface SuggestionBulkBarProperties {
  /** The suggestions the list shows under its current filter, exactly as shown. */
  suggestions: readonly SuggestionDto[];
}

/**
 * Accepts or rejects all suggestions a list shows, or those of one proposal among them, in one press.
 * It sends the ids and versions on screen, so a suggestion that arrived or changed meanwhile is never
 * decided unseen; that and Undo take the place of a confirmation.
 *
 * @param props - The suggestions shown.
 * @returns The bar, or nothing when there is nothing to decide together.
 */
export function SuggestionBulkBar({ suggestions }: SuggestionBulkBarProperties) {
  const { canDecide, busy, accept, reject } = useSuggestionDecisions();
  const [scope, setScope] = useState(EVERYTHING);

  const proposals = useMemo(() => {
    const titles = new Map<string, { title: string; count: number }>();
    for (const { proposal } of suggestions) {
      if (proposal === null) continue;
      titles.set(proposal.id, { title: proposal.title.text, count: (titles.get(proposal.id)?.count ?? 0) + 1 });
    }
    return titles;
  }, [suggestions]);

  if (!canDecide || suggestions.length < 2) return null;

  // A proposal whose last suggestion was decided leaves the list, and the scope with it.
  const chosen = proposals.has(scope) ? scope : EVERYTHING;
  const inScope = chosen === EVERYTHING ? suggestions : suggestions.filter(({ proposal }) => proposal?.id === chosen);
  const acceptable = inScope.filter(({ outcome }) => outcome === 'OPEN');
  const rejectable = inScope.filter(({ outcome }) => outcome !== 'ACCEPTING');
  const options: SelectOption[] = [
    { value: EVERYTHING, label: `All shown (${suggestions.length})` },
    ...[...proposals].map(([id, { title, count }]) => ({ value: id, label: `${title} (${count})` })),
  ];
  const wait = busy && 'Another decision is on its way';

  return (
    <div role="group" aria-label="Decide on several suggestions" data-testid="suggestion-bulk-bar" className="flex flex-wrap items-center gap-1 rounded-md border bg-muted/40 p-1.5">
      {proposals.size > 0 && (
        <div className="min-w-32 flex-1">
          <Select size="compact" aria-label="Which suggestions" value={chosen} options={options} onChange={setScope} data-testid="suggestion-bulk-scope" />
        </div>
      )}
      <Button
        size="compact"
        icon={<Check />}
        disabledReason={wait || (acceptable.length === 0 && 'None of these can be accepted')}
        data-testid="suggestion-bulk-accept"
        onClick={() => void accept(acceptable)}
      >
        {`Accept ${acceptable.length}`}
      </Button>
      <Button
        size="compact"
        variant="outline"
        icon={<X />}
        disabledReason={wait || (rejectable.length === 0 && 'Somebody is accepting these')}
        data-testid="suggestion-bulk-reject"
        onClick={() => void reject(rejectable)}
      >
        {`Reject ${rejectable.length}`}
      </Button>
    </div>
  );
}
