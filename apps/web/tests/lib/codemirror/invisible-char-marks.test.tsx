import { appendVisibleText, invisibleCharDecorations, splitInvisible } from '@/lib/codemirror/invisible-char-marks';

const RLO = String.fromCodePoint(0x20_2E);
const ZWSP = String.fromCodePoint(0x20_0B);
const ZWJ = String.fromCodePoint(0x20_0D);
const TAG_A = String.fromCodePoint(0x0E_00_41);

function labels(text: string): (string | undefined)[] {
  return splitInvisible(text).flatMap(({ mark }) => (mark === null ? [] : [mark.label]));
}

describe('splitInvisible', () => {
  it('names direction overrides, zero-width characters, tag characters and unusual spaces', () => {
    expect(labels(`a${RLO}b${ZWSP}c${TAG_A}d\u00A0e\u0007f\r`)).toEqual(['RLO', 'ZWSP', 'U+E0041', 'NBSP', 'U+0007', 'CR']);
  });

  it('keeps every character, so the runs join back to the text', () => {
    const text = `x${RLO}${ZWSP}y\n\tz é 漢 ${TAG_A}`;
    expect(splitInvisible(text).map((run) => run.text).join('')).toBe(text);
  });

  it('leaves ordinary text, tabs, line breaks and accents alone', () => {
    expect(splitInvisible('== Título\n\tcafé — “ok”')).toEqual([{ text: '== Título\n\tcafé — “ok”', mark: null }]);
    expect(splitInvisible('')).toEqual([]);
  });

  it('leaves the joiners inside an emoji alone, but not one between letters', () => {
    expect(labels(`👩${ZWJ}💻 ❤\uFE0F 👨🏽${ZWJ}🔧`)).toEqual([]);
    expect(labels(`a${ZWJ}b\uFE0F`)).toEqual(['ZWJ', 'U+FE0F']);
  });

  it('gives the full name and code for the tooltip', () => {
    expect(splitInvisible(RLO)[0]?.mark?.title).toBe('Right-to-left override (U+202E)');
    expect(splitInvisible(TAG_A)[0]?.mark?.title).toBe('Invisible character (U+E0041)');
  });
});

describe('appendVisibleText', () => {
  it('shows names in place of the characters and reads nothing as HTML', () => {
    const parent = document.createElement('p');
    appendVisibleText(parent, `<b>pay${RLO}</b>`);
    expect(parent.querySelector('b')).toBeNull();
    expect(parent.textContent).toBe('<b>payRLO</b>');
    expect(parent.querySelector('.invisible-char')).toHaveAttribute('aria-label', 'Right-to-left override (U+202E)');
  });
});

describe('invisibleCharDecorations', () => {
  it('places one decoration over each invisible character of a stretch', () => {
    const found = invisibleCharDecorations(`ab${RLO}c${TAG_A}`, 10);
    expect(found.map(({ from, to }) => [from, to])).toEqual([
      [12, 13],
      [14, 16],
    ]);
  });
});
