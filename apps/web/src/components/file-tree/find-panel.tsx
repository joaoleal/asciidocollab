'use client';
import { useRef, useEffect } from 'react';
import { ChevronUp, ChevronDown, X } from 'lucide-react';
import { IconButton } from '@/components/ui/button';

interface Properties {
  query: string;
  onQueryChange: (q: string) => void;
  matchCount: number;
  currentMatchIndex: number;
  onNext: () => void;
  onPrev: () => void;
  onDismiss: () => void;
}

/** Renders the find-in-tree search input with navigation buttons and match counter. */
export function FindPanel({ query, onQueryChange, matchCount, currentMatchIndex, onNext, onPrev, onDismiss }: Properties) {
  const inputReference = useRef<HTMLInputElement>(null);
  const hasQuery = query.length > 0;
  const hasMatches = matchCount > 0;

  useEffect(() => {
    // Deferred past the closing menu's focus trap. The menu itself does not take the focus back afterwards:
    // `FileTreeActions` stops that when "Find File" was the entry chosen.
    const id = setTimeout(() => inputReference.current?.focus(), 0);
    return () => clearTimeout(id);
  }, []);

  return (
    <div className="flex items-center gap-1 px-2 py-1 border-b bg-muted/40">
      <input
        ref={inputReference}
        type="text"
        value={query}
        onChange={(event) => onQueryChange(event.target.value)}
        onKeyDown={(event) => { if (event.key === 'Enter') onNext(); }}
        placeholder="Find file…"
        className="flex-1 bg-transparent text-sm outline-none min-w-0"
      />
      <span className="text-xs text-muted-foreground whitespace-nowrap">
        {hasQuery && !hasMatches && 'no matches'}
        {hasMatches && `${currentMatchIndex + 1} of ${matchCount}`}
      </span>
      <IconButton size="compact" label="previous match" tooltip="Previous match" icon={<ChevronUp />} onClick={onPrev} />
      <IconButton size="compact" label="next match" tooltip="Next match" icon={<ChevronDown />} onClick={onNext} />
      <IconButton size="compact" label="dismiss" tooltip="Close search" icon={<X />} onClick={onDismiss} />
    </div>
  );
}
