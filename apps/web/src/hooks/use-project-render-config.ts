'use client';

/**
 * Loads and persists a project's render configuration. The loaded config feeds the composition root's
 * attribute seam (so both the HTML preview and the PDF export honour it) and the project-settings UI.
 */
import { useCallback, useState } from 'react';
import { useSharedProjectRead } from '@/hooks/use-shared-project-read';
import { renderConfigApi } from '@/lib/api/render-config';
import { ApiError } from '@/lib/api/transport';
import { SharedProjectRead } from '@/lib/shared-project-read';
import type { RenderConfig } from '@asciidocollab/shared';

/** The state and actions exposed for a project's render configuration. */
export interface UseProjectRenderConfig {
  /** The current configuration (empty until loaded, and when none is set). */
  config: RenderConfig;
  /** True while the initial fetch is in flight. */
  loading: boolean;
  /**
   * True once the stored configuration has actually been READ.
   *
   * Distinct from `!loading`, and the distinction is load-bearing: a failed fetch also ends the
   * loading state, but leaves `config` at its empty default — indistinguishable from a project that
   * has stored nothing. Saving is a whole-document replace, so an editor that seeded its draft from
   * that empty default and let the viewer save would erase every setting the project had. A consumer
   * must not offer editing until this is true. `error` is NOT a substitute: it is also set by a
   * failed save, after which the draft is real and editing must remain possible.
   */
  loaded: boolean;
  /** True while a save is in flight. */
  saving: boolean;
  /** The last load/save error message, or null. */
  error: string | null;
  /**
   * Persist a new configuration; resolves true on success, false on failure.
   *
   * @param next - The configuration to persist.
   */
  save: (next: RenderConfig) => Promise<boolean>;
}

const EMPTY: RenderConfig = {};

/** Read once for everything on the page that uses it, and again when a page is opened. */
const sharedRenderConfig = new SharedProjectRead(async (projectId: string) => {
  const response = await renderConfigApi.get(projectId);
  return response.data;
});

/** The message of a refusal the server explained, or `fallback`. */
function messageOf(failure: unknown, fallback: string): string {
  return failure instanceof ApiError ? failure.message : fallback;
}

/** React hook over the project render-config API. All components using it share one request. */
export function useProjectRenderConfig(projectId: string): UseProjectRenderConfig {
  const { value, loading, failure } = useSharedProjectRead(sharedRenderConfig, projectId);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  const save = useCallback(
    async (next: RenderConfig): Promise<boolean> => {
      setSaving(true);
      setSaveError(null);
      try {
        const response = await renderConfigApi.save(projectId, next);
        sharedRenderConfig.adopt(projectId, response.data);
        return true;
      } catch (error_) {
        setSaveError(messageOf(error_, 'Failed to save render configuration.'));
        return false;
      } finally {
        setSaving(false);
      }
    },
    [projectId],
  );

  const loadError = failure === null ? null : messageOf(failure, 'Failed to load render configuration.');
  return { config: value ?? EMPTY, loading, loaded: value !== null, saving, error: saveError ?? loadError, save };
}
