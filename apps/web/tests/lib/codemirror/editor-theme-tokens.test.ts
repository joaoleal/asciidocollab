/**
 * Guards the fixed-palette editor themes (Dracula, Tomorrow, Espresso, High Contrast).
 *
 * The editor's highlight style and widget themes read the app design tokens. A theme with its own
 * background must redefine every one of them, or the app light/dark value is drawn on the theme
 * background (light-mode greys on Dracula, near-white text on Tomorrow). The token list is read from
 * the theme sources, so a token added to the editor later fails here until each theme defines it.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { parseHSL, wcagContrastRatio } from './color-utilities';

const SRC = path.join(__dirname, '../../../src');
const THEMES = ['dracula', 'tomorrow', 'espresso', 'high-contrast'] as const;

/** Every `--name` a theme source reads through `c("--name")` / `cOr("--name", …)`. */
function tokensReadBy(file: string): Set<string> {
  const text = readFileSync(path.join(SRC, file), 'utf8');
  return new Set([...text.matchAll(/\b(?:c|cOr)\(\s*["'](--[a-z0-9-]+)["']/g)].map((m) => m[1]));
}

/** The `--name: H S% L%` declarations of a theme's token block. */
function themeTokens(theme: string): Map<string, string> {
  const css = readFileSync(path.join(SRC, `components/editor/themes/theme-${theme}.css`), 'utf8');
  return new Map([...css.matchAll(/(--[a-z0-9-]+):\s*([\d.]+ [\d.]+% [\d.]+%);/g)].map((m) => [m[1], m[2]]));
}

const REQUIRED = new Set([
  ...tokensReadBy('lib/codemirror/asciidoc-theme.ts'),
  ...tokensReadBy('lib/codemirror/search-panel-theme.ts'),
]);

/** Contrast of a token against the theme background. */
function contrast(tokens: Map<string, string>, fg: string, bg = '--background'): number {
  const f = tokens.get(fg);
  const b = tokens.get(bg);
  if (!f || !b) throw new Error(`missing ${fg} or ${bg}`);
  return wcagContrastRatio(parseHSL(f), parseHSL(b));
}

describe.each(THEMES)('the %s editor theme', (theme) => {
  const tokens = themeTokens(theme);

  it('defines every design token the editor reads, so none falls through to the app palette', () => {
    // The scan must find the editor's tokens at all, or this check passes having compared nothing.
    expect([...REQUIRED]).toEqual(expect.arrayContaining(['--foreground', '--markup', '--syntax-heading', '--admon-note-bg']));
    const missing = [...REQUIRED].filter((name) => !tokens.has(name));
    expect(missing).toEqual([]);
  });

  it.each([
    '--foreground', '--syntax-heading', '--syntax-h1', '--syntax-h2', '--syntax-h3', '--syntax-attr',
    '--syntax-link', '--syntax-string', '--syntax-keyword', '--attrref', '--syntax-callout', '--muted-foreground',
    '--syntax-marker', '--syntax-punct',
  ])('draws %s at body-text contrast (4.5:1) on its background', (token) => {
    expect(contrast(tokens, token)).toBeGreaterThanOrEqual(4.5);
  });

  it('keeps comments readable (3:1, or 7:1 in High Contrast) on its background', () => {
    expect(contrast(tokens, '--syntax-comment')).toBeGreaterThanOrEqual(theme === 'high-contrast' ? 7 : 3);
  });

  // Markup (`==`, `*`, `|`) deliberately recedes below body text, as the app palette's does, but
  // must not melt into the background.
  // The backticks around inline code are markup drawn on the code chip.
  it.each(['--background', '--syntax-code-bg'])('keeps receding markup visible (2.4:1, or 7:1 in High Contrast) on %s', (background) => {
    expect(contrast(tokens, '--markup', background)).toBeGreaterThanOrEqual(theme === 'high-contrast' ? 7 : 2.4);
  });

  it('sets printed list markers apart from receding markup', () => {
    expect(contrast(tokens, '--syntax-marker')).toBeGreaterThan(contrast(tokens, '--markup') * 1.3);
  });

  it.each(['note', 'tip', 'warning', 'important', 'caution'])('draws the %s admonition label at 4.5:1 on its chip', (kind) => {
    expect(contrast(tokens, `--admon-${kind}-fg`, `--admon-${kind}-bg`)).toBeGreaterThanOrEqual(4.5);
  });

  it('draws inline code at 4.5:1 on its chip', () => {
    expect(contrast(tokens, '--syntax-code-fg', '--syntax-code-bg')).toBeGreaterThanOrEqual(4.5);
  });
});
