import { EDITOR_PANEL_MIN_WIDTH, editorPanelMinSize } from '@/lib/editor/editor-panel-min-size';

const BOTH = { preview: true, comments: true };
const PREVIEW_ONLY = { preview: true, comments: false };

describe('editorPanelMinSize', () => {
  it('keeps the editor at least 240 px wide in a narrow panel group', () => {
    const groupWidth = 752;
    expect((editorPanelMinSize(groupWidth, BOTH) / 100) * groupWidth).toBeGreaterThanOrEqual(EDITOR_PANEL_MIN_WIDTH);
  });

  it('keeps the 20 % floor in a wide group, where 240 px is less', () => {
    expect(editorPanelMinSize(1600, BOTH)).toBe(20);
  });

  it('keeps 240 px beside the preview alone in a small window, where the comments panel is closed', () => {
    const groupWidth = 380;
    expect((editorPanelMinSize(groupWidth, PREVIEW_ONLY) / 100) * groupWidth).toBeGreaterThanOrEqual(EDITOR_PANEL_MIN_WIDTH);
  });

  it('never claims the room the open panels need for their own minimums', () => {
    expect(editorPanelMinSize(300, BOTH)).toBe(58);
    expect(editorPanelMinSize(250, PREVIEW_ONLY)).toBe(80);
  });

  it('uses the 20 % floor before the group has been laid out', () => {
    expect(editorPanelMinSize(null, BOTH)).toBe(20);
    expect(editorPanelMinSize(0, BOTH)).toBe(20);
  });
});
