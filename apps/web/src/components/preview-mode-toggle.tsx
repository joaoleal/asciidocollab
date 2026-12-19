'use client';

import { SegmentedControl } from '@/components/ui/segmented-control';

/** Which rendering a preview panel shows: styled HTML or the paginated PDF. */
export type PreviewMode = 'html' | 'pdf';

/** Presentational contract for the HTML/PDF preview-mode switch. */
export interface PreviewModeToggleProperties {
  /** The currently selected preview mode. */
  mode: PreviewMode;
  /**
   * Called when the user picks a different preview mode.
   *
   * @param mode - The newly selected preview mode.
   */
  onModeChange: (mode: PreviewMode) => void;
}

/**
 * A small segmented control that switches the shared preview panel between its HTML and PDF
 * renderings. Both preview surfaces render this in their header so the choice reads the same on
 * either side, and the active mode is reflected via `aria-pressed` for assistive technology.
 *
 * @param properties - The current mode and the change handler.
 * @returns The two-button segmented toggle.
 */
export function PreviewModeToggle({ mode, onModeChange }: PreviewModeToggleProperties) {
  return (
    <SegmentedControl
      label="Preview mode"
      options={[
        { value: 'html', label: 'HTML', tooltip: 'Live web page preview', testId: 'preview-mode-html' },
        { value: 'pdf', label: 'PDF', tooltip: 'Paginated PDF preview', testId: 'preview-mode-pdf' },
      ]}
      value={mode}
      onChange={onModeChange}
    />
  );
}
