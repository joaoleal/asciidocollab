import { PRESSED_INDICATOR } from '@/components/ui/pressed-indicator';
import { contrastOf } from '../../lib/codemirror/color-utilities';
import { THEMES, classColour, tokenColour } from '../../lib/theme-tokens';

describe.each(THEMES)('the pressed and selected underline in the %s theme', (_theme, tokens) => {
  const bar = classColour(tokens, PRESSED_INDICATOR, tokenColour(tokens, 'background'));

  test.each(['accent', 'background', 'card'])('stands out at least 3:1 against the %s colour it sits on', (surface) => {
    expect(contrastOf(bar, tokenColour(tokens, surface))).toBeGreaterThanOrEqual(3);
  });
});
