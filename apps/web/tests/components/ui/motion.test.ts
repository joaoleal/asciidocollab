import { FADE_MOTION, OVERLAY_ENTER_MOTION, OVERLAY_MOTION } from '@/components/ui/motion';

describe('an overlay on its way out', () => {
  test('takes no clicks, so a double click cannot run its button twice', () => {
    expect(OVERLAY_MOTION).toContain('data-[state=closed]:pointer-events-none!');
  });

  test('goes at once when its content goes with it', () => {
    expect(OVERLAY_ENTER_MOTION).not.toContain('data-[state=closed]');
  });

  test('leaves the backdrop to catch that second click instead of the page behind', () => {
    expect(FADE_MOTION).not.toContain('pointer-events-none');
  });
});
