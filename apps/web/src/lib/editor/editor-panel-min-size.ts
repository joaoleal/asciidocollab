/** The narrowest the editor panel may be dragged: below it the editor toolbar has no room for its tab row. */
export const EDITOR_PANEL_MIN_WIDTH = 240;

/** The percentage floor the editor panel had before it had a width in pixels, kept for wide windows. */
const MIN_PERCENT = 20;

/** The preview panel's minimum, a percentage of the editor's panel group. */
export const PREVIEW_PANEL_MIN_SIZE = 20;

/** The comments panel's minimum, a percentage of the same group: its tab labels wrap below it. */
export const COMMENTS_PANEL_MIN_SIZE = 22;

/** The most the editor's minimum may claim, so the preview and comments panels keep their own minimums. */
const MAX_PERCENT = 100 - PREVIEW_PANEL_MIN_SIZE - COMMENTS_PANEL_MIN_SIZE;

/**
 * The editor panel's minimum size as the panel library takes it, a percentage of its panel group.
 * The library only knows percentages, so a pixel floor has to follow the group's width.
 *
 * @param groupWidth - The panel group's width in CSS pixels, or null before it has been laid out.
 * @returns The minimum percentage: enough for `EDITOR_PANEL_MIN_WIDTH`, never under 20, and never more than the preview and comments panels leave.
 */
export function editorPanelMinSize(groupWidth: number | null): number {
  if (groupWidth === null || groupWidth <= 0) return MIN_PERCENT;
  const percent = (EDITOR_PANEL_MIN_WIDTH / groupWidth) * 100;
  return Math.min(MAX_PERCENT, Math.max(MIN_PERCENT, Math.ceil(percent * 100) / 100));
}
