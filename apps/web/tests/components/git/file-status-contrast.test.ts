import { FILE_STATUS_STYLES } from '@/components/git/pending-changes-model';
import { contrastOf } from '../../lib/codemirror/color-utilities';
import { THEMES, classColour, tokenColour } from '../../lib/theme-tokens';

// File names in the git lists are drawn in their status colour at normal text size, so every one of
// those colours has to reach 4.5:1 on every surface a row can have, in both themes.

const SURFACES = ['background', 'popover', 'accent'];
/** The project tree's selected row. */
const SELECTED_ROW = 'bg-primary/10';

describe.each(THEMES)('file status colours in the %s theme', (_theme, tokens) => {
  it.each(Object.entries(FILE_STATUS_STYLES))('%s names are readable on every row background', (_kind, { className }) => {
    const surfaces = [
      ...SURFACES.map((name) => ({ name, surface: tokenColour(tokens, name) })),
      { name: SELECTED_ROW, surface: classColour(tokens, SELECTED_ROW, tokenColour(tokens, 'background')) },
    ];
    const ratios = surfaces.map(({ name, surface }) => {
      return { name, ratio: contrastOf(classColour(tokens, className, surface), surface) };
    });
    expect(ratios.filter(({ ratio }) => ratio < 4.5)).toEqual([]);
  });
});
