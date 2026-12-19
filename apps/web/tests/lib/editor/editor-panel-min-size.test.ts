import { EDITOR_PANEL_MIN_WIDTH, editorPanelMinSize } from '@/lib/editor/editor-panel-min-size';

describe('editorPanelMinSize', () => {
  it('keeps the editor at least 240 px wide in a narrow panel group', () => {
    const groupWidth = 752;
    expect((editorPanelMinSize(groupWidth) / 100) * groupWidth).toBeGreaterThanOrEqual(EDITOR_PANEL_MIN_WIDTH);
  });

  it('keeps the 20 % floor in a wide group, where 240 px is less', () => {
    expect(editorPanelMinSize(1600)).toBe(20);
  });

  it('never claims the room the preview and comments panels need for their own minimums', () => {
    expect(editorPanelMinSize(300)).toBe(58);
  });

  it('uses the 20 % floor before the group has been laid out', () => {
    expect(editorPanelMinSize(null)).toBe(20);
    expect(editorPanelMinSize(0)).toBe(20);
  });
});
