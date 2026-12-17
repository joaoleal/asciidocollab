import { referenceTargetFor } from '@asciidocollab/asciidoc-core';
import type { CompletionSource, CompletionContext, CompletionResult, Completion } from '@codemirror/autocomplete';
import { relativeIncludePath } from '@/lib/asciidoc/include-path';

/**
 * Include path completion source factory — triggers after "include::".
 * Supports mid-path narrowing: after typing a prefix like "docs/", completions
 * narrow to only paths starting with that prefix (FR-IN-002).
 *
 * Offered paths are relativized to the authoring file (`getFromPath`) so the
 * inserted target resolves correctly under Asciidoctor's file-relative rules.
 */
export function createIncludeCompletionSource(
  paths: string[] | (() => string[]),
  getFromPath: () => string | null = () => null,
): CompletionSource {
  return (context: CompletionContext): CompletionResult | null => {
    const match = context.matchBefore(/include::[^\n[]*/);
    if (!match) return null;

    const fromPath = getFromPath();
    const currentPaths = (typeof paths === 'function' ? paths() : paths).map((p) => relativeIncludePath(fromPath, p));
    const prefix = match.text.slice('include::'.length);
    const filtered = currentPaths.filter((filePath) => filePath.startsWith(prefix));

    // A file no target can name (a name holding `%20`) is left out: written as it is, it would name
    // a different file. The list shows the path; the macro gets it escaped where its syntax requires.
    const options: Completion[] = filtered.flatMap((label) => {
      const written = referenceTargetFor(label, 'include');
      if (!written.ok) return [];
      const { target } = written;
      return [{
        label,
        type: 'file',
        apply: (view, _completion, from, to) => {
          view.dispatch({
            changes: { from, to, insert: `${target}[]` },
            selection: { anchor: from + target.length + 1 },
          });
        },
      }];
    });

    return {
      from: match.from + 'include::'.length,
      options,
      filter: false,
    };
  };
}
