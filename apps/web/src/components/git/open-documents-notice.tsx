'use client';

import type { OpenDocument } from '@/hooks/use-open-documents';

/** Props for {@link OpenDocumentsNotice}. */
export interface OpenDocumentsNoticeProperties {
  /** The documents open for live editing, as listed by `useOpenDocuments`. */
  documents: readonly OpenDocument[];
  /** True while the paths of other members' documents are still being resolved. */
  loading: boolean;
}

function describeOpenBy(names: readonly string[]): string {
  if (names.length <= 1) return names.join('');
  return `${names.slice(0, -1).join(', ')} and ${names.at(-1) ?? ''}`;
}

/**
 * Names each document open for live editing and who has it open, so a pull or branch-switch warning
 * says whose screen it will change instead of a vague "open files". Renders nothing when no one has
 * a document open that the viewer can see (the server may still know of one, e.g. a tab whose
 * presence has not arrived yet — the warning above the list stays true either way).
 *
 * @param props - The open documents and whether they are still loading.
 * @returns The list, a loading line, or nothing.
 */
export function OpenDocumentsNotice({ documents, loading }: OpenDocumentsNoticeProperties) {
  if (loading) {
    return <p className="text-xs text-muted-foreground">Finding who has documents open…</p>;
  }
  if (documents.length === 0) return null;
  return (
    <div className="space-y-0.5 text-xs">
      <p className="font-medium text-foreground">Open right now</p>
      <ul aria-label="Documents open for live editing" className="space-y-0.5">
        {documents.map((document) => (
          <li key={document.path ?? '(unresolved)'} className="flex min-w-0 gap-1">
            <span className="truncate font-mono" title={document.path ?? undefined}>
              {document.path ?? 'other documents'}
            </span>
            <span className="shrink-0 text-muted-foreground">— open by {describeOpenBy(document.openBy)}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
