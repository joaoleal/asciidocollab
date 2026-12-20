/** The narrowest the editor panel may be dragged: below it the editor toolbar has no room for its tab row. */
export const EDITOR_PANEL_MIN_WIDTH = 240;

/** The percentage floor the editor panel had before it had a width in pixels, kept for wide windows. */
const MIN_PERCENT = 20;

/** The preview panel's minimum, a percentage of the editor's panel group. */
export const PREVIEW_PANEL_MIN_SIZE = 20;

/** The comments panel's minimum, a percentage of the same group: its tab labels wrap below it. */
export const COMMENTS_PANEL_MIN_SIZE = 22;

/**
 * The editor panel's minimum size as the panel library takes it, a percentage of its panel group.
 * The library only knows percentages, so a pixel floor has to follow the group's width. The cap leaves room for the
 * minimums of the panels shown beside the editor, and only those: a closed panel needs none.
 *
 * @param groupWidth - The panel group's width in CSS pixels, or null before it has been laid out.
 * @param shown - Which other panels share the group.
 * @param shown.preview - Whether the preview panel is open.
 * @param shown.comments - Whether the comments panel is open.
 * @returns The minimum percentage: enough for `EDITOR_PANEL_MIN_WIDTH` where the group allows, never under 20.
 */
export function editorPanelMinSize(groupWidth: number | null, shown: { preview: boolean; comments: boolean }): number {
  if (groupWidth === null || groupWidth <= 0) return MIN_PERCENT;
  const others = (shown.preview ? PREVIEW_PANEL_MIN_SIZE : 0) + (shown.comments ? COMMENTS_PANEL_MIN_SIZE : 0);
  const percent = (EDITOR_PANEL_MIN_WIDTH / groupWidth) * 100;
  return Math.min(100 - others, Math.max(MIN_PERCENT, Math.ceil(percent * 100) / 100));
}
