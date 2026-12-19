'use client';

/**
 * Loads the PDF converter-extension catalogue for a project.
 *
 * Read-only: the project's SELECTION lives in the render config and is edited through that draft, so
 * this hook supplies only what is on offer. Keeping the two apart is what stops the extensions
 * section saving a partial config and wiping its sibling sections.
 */
import { useSharedProjectRead } from '@/hooks/use-shared-project-read';
import { pdfExtensionsApi, type PdfExtensionCatalogue } from '@/lib/api/pdf-extensions';
import { ApiError } from '@/lib/api/transport';
import { SharedProjectRead } from '@/lib/shared-project-read';

/** The catalogue and its load state. */
export interface UsePdfExtensions {
  /** The assembled catalogue, or null until it loads. */
  catalogue: PdfExtensionCatalogue | null;
  /** True while the first fetch is in flight. */
  loading: boolean;
  /** The load error message, or null. */
  error: string | null;
}

const EMPTY: PdfExtensionCatalogue = {
  entries: [],
  staleSelections: [],
  excluded: [],
  conflicts: [],
};

/** Read once for everything on the page that uses it, and again when a page is opened. */
const sharedCatalogue = new SharedProjectRead(async (projectId: string) => {
  const response = await pdfExtensionsApi.get(projectId);
  return response.data ?? EMPTY;
});

/** React hook over the project's extension catalogue. All components using it share one request. */
export function usePdfExtensions(projectId: string): UsePdfExtensions {
  const { value, loading, failure } = useSharedProjectRead(sharedCatalogue, projectId);
  const explained = failure instanceof ApiError ? failure.message : 'Failed to load PDF extensions.';
  return { catalogue: value, loading, error: failure === null ? null : explained };
}
