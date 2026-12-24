import { contrastOf } from '../lib/codemirror/color-utilities';
import { THEMES, tokenColour } from '../lib/theme-tokens';

// Every agent indicator (badge, marker, highlight) draws in the one agent colour. Its text must read at
// 4.5:1 on every surface it sits on, and as a mark (an outline, a dot) it must stand out at 3:1 from
// the surfaces around it, in both themes.

const SURFACES = ['background', 'card', 'popover', 'muted', 'accent', 'agent-bg'];

describe.each(THEMES)('the agent colour in the %s theme', (_theme, tokens) => {
  it.each(SURFACES)('reads as text at 4.5:1 on %s', (surface) => {
    expect(contrastOf(tokenColour(tokens, 'agent'), tokenColour(tokens, surface))).toBeGreaterThanOrEqual(4.5);
  });

  it.each(['background', 'card', 'popover'])('stands out as a mark at 3:1 from %s', (surface) => {
    expect(contrastOf(tokenColour(tokens, 'agent'), tokenColour(tokens, surface))).toBeGreaterThanOrEqual(3);
  });

  it('is told apart from the primary colour, so an agent never looks like an ordinary control', () => {
    expect(tokens.get('agent')).not.toBe(tokens.get('primary'));
  });
});
