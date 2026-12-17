'use client';

import { PREVIEW_STYLE_VALUES } from '@asciidocollab/primitives';
import type { PreviewStyleValue } from '@asciidocollab/primitives';
import { SegmentedControl } from '@/components/ui/segmented-control';
import { Select } from '@/components/ui/select';

// Re-exported so existing call sites keep importing the guard from the control they render.
export { isPreviewStyleValue } from '@asciidocollab/primitives';
export type { PreviewStyleValue } from '@asciidocollab/primitives';

/** Display labels for each token. Labels are display-only and never stored. */
export const PREVIEW_STYLE_LABELS: Record<PreviewStyleValue, string> = {
  asciidocollab: 'Asciidocollab',
  asciidoctor: 'Asciidoctor',
  print: 'Print',
};

/**
 * What each style is for, offered to a screen reader and as a pointer hint.
 *
 * The Print option needs one in particular: its name says what it looks like, not that it is still
 * the live HTML preview rather than the PDF. It carries the boundary too — an approximation that
 * never says so is one an author will eventually trust for a question it cannot answer, and this
 * description is where that is said, rather than in a banner over the page it describes.
 */
export const PREVIEW_STYLE_DESCRIPTIONS: Record<PreviewStyleValue, string> = {
  asciidocollab: 'The application’s own preview styling.',
  asciidoctor: 'Asciidoctor’s default HTML styling.',
  print:
    'The live preview dressed in the PDF export’s page geometry, typography and colours. Not paginated — the PDF preview and the export remain the authority on page breaks, headers, footers and page numbers.',
};

interface PreviewStyleControlProperties {
  /** Currently active style token. */
  value: PreviewStyleValue;
  /**
   * Called when the user picks an option.
   *
   * @param value - The newly selected style token.
   */
  onChange: (value: PreviewStyleValue) => void;
  /** Renders a denser variant for the preview header row. */
  compact?: boolean;
  /** Draws a drop-down with the same choices instead, for a place without room for all of them side by side. */
  narrow?: boolean;
  /** Optional id-friendly label for the surrounding group (accessibility). */
  ariaLabel?: string;
}

/** The choice of preview rendering style, side by side or, where that does not fit, as a drop-down. */
export function PreviewStyleControl({
  value,
  onChange,
  compact = false,
  narrow = false,
  ariaLabel = 'Preview style',
}: PreviewStyleControlProperties) {
  const size = compact ? 'compact' : 'form';
  if (narrow) {
    return (
      <Select
        aria-label={ariaLabel}
        size={size}
        layout="hug"
        tooltip={PREVIEW_STYLE_DESCRIPTIONS[value]}
        options={PREVIEW_STYLE_VALUES.map((option) => ({
          value: option,
          label: PREVIEW_STYLE_LABELS[option],
          description: PREVIEW_STYLE_DESCRIPTIONS[option],
        }))}
        value={value}
        onChange={onChange}
        data-testid="preview-style"
      />
    );
  }
  return (
    <SegmentedControl
      label={ariaLabel}
      size={size}
      options={PREVIEW_STYLE_VALUES.map((option) => ({
        value: option,
        label: PREVIEW_STYLE_LABELS[option],
        tooltip: PREVIEW_STYLE_DESCRIPTIONS[option],
        testId: `preview-style-${option}`,
      }))}
      value={value}
      onChange={onChange}
    />
  );
}
