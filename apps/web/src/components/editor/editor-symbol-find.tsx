'use client';

import React from 'react';
import { Button } from '@/components/ui/button';
import { Pressable } from '@/components/ui/pressable';
import { Select, type SelectOption } from '@/components/ui/select';
import type { SymbolUsage, RenameSymbolKind } from '@/lib/api/projects';

const SYMBOL_KINDS: readonly SelectOption<RenameSymbolKind>[] = [
  { value: 'anchor', label: 'id / anchor' },
  { value: 'attribute', label: 'attribute' },
];

/** Props for {@link EditorSymbolFind}. */
interface EditorSymbolFindProperties {
  /** The selected symbol kind. */
  kind: RenameSymbolKind;
  /** The symbol name being searched. */
  name: string;
  /** Whether a find is in flight. */
  loading: boolean;
  /** The current usages, or `null` when no search has resolved yet. */
  usages: SymbolUsage[] | null;
  // Updates the selected symbol kind.
  onKindChange: (kind: RenameSymbolKind) => void;
  // Updates the symbol name.
  onNameChange: (name: string) => void;
  // Runs a find for the given name.
  onFind: (name: string) => void;
  // Navigates to a usage (file + offset range).
  onNavigate: (usage: SymbolUsage) => void;
}

/** Renders the find-usages list body (loading / empty / prompt / results). */
function renderUsages(
  loading: boolean,
  usages: SymbolUsage[] | null,
  onNavigate: (usage: SymbolUsage) => void,
) {
  if (loading && usages === null) {
    return <li className="px-3 py-2 text-sm text-muted-foreground">Searching…</li>;
  }
  if (usages === null) {
    return <li className="px-3 py-2 text-sm text-muted-foreground">Find usages to list references.</li>;
  }
  if (usages.length === 0) {
    return <li className="px-3 py-2 text-sm text-muted-foreground">No usages found.</li>;
  }
  return usages.map((usage) => (
    <li key={`${usage.fileNodeId}:${usage.range.from}`}>
      <Pressable
        className="flex w-full items-baseline justify-between gap-3 px-3 py-1.5 text-sm hover:bg-muted"
        onClick={() => onNavigate(usage)}
      >
        <span className="truncate font-medium">{usage.path}</span>
        <span className="shrink-0 text-xs text-muted-foreground">{usage.kind}</span>
      </Pressable>
    </li>
  ));
}

/**
 * Find-usages section of the symbol-refactor dialog: the kind/name
 * toolbar and the cross-file usages list. Purely presentational; all state and
 * the network call live in the container.
 */
export function EditorSymbolFind({
  kind,
  name,
  loading,
  usages,
  onKindChange,
  onNameChange,
  onFind,
  onNavigate,
}: EditorSymbolFindProperties) {
  return (
    <>
      <div className="flex shrink-0 items-center gap-2">
        <Select aria-label="Symbol kind" layout="hug" options={SYMBOL_KINDS} value={kind} onChange={onKindChange} />
        <input
          type="text"
          aria-label="Symbol name"
          placeholder="symbol name"
          value={name}
          onChange={(event) => onNameChange(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter') onFind(name);
          }}
          className="min-w-0 flex-1 h-9 rounded-md border border-input bg-background px-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        />
        <Button variant="outline" onClick={() => onFind(name)}>
          Find usages
        </Button>
      </div>

      <ul className="scroll-area max-h-60 overflow-y-auto rounded-md border py-1" aria-label="Usages">
        {renderUsages(loading, usages, onNavigate)}
      </ul>
    </>
  );
}
