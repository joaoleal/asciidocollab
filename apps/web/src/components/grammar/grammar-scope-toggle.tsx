'use client';

import { SegmentedControl } from '@/components/ui/segmented-control';
import type { LintScope } from '@/lib/codemirror/harper/harper-linter-source';

/** Props for {@link GrammarScopeToggle}. */
export interface GrammarScopeToggleProperties {
  /** The current lint scope. */
  scope: LintScope;
  /**
   * Change the lint scope.
   *
   * @param next - The new scope.
   */
  onScopeChange: (next: LintScope) => void;
}

const OPTIONS: readonly { value: LintScope; label: string }[] = [
  { value: 'this-file', label: 'This file' },
  { value: 'whole-document', label: 'Whole document' },
];

/**
 * A two-way toggle for how much of the writing the panel reports on, using the same vocabulary as the
 * review rail's this-file / everything pair.
 *
 * "This file" lists the issues in the file open in the editor. "Whole document" adds the issues in the
 * other files the document pulls in with `include::` — those live in files this editor is not showing,
 * so they are listed with their file and line rather than underlined. It is a per-view preference: it
 * never changes what other collaborators check, and it is not persisted between sessions.
 *
 * @param properties - The current scope and change handler.
 * @returns The toggle element.
 */
export function GrammarScopeToggle({ scope, onScopeChange }: GrammarScopeToggleProperties): React.JSX.Element {
  return (
    <SegmentedControl kind="radio" label="Grammar check scope" options={OPTIONS} value={scope} onChange={onScopeChange} />
  );
}
