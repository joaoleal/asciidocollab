import { readFileSync } from 'node:fs';
import path from 'node:path';
import { hslToSRGB, parseHSL, type RGB } from './codemirror/color-utilities';

// The design tokens as the stylesheet itself declares them, so that a contrast test fails when the
// stylesheet changes, not when a copy of it does.

const CSS = readFileSync(path.join(__dirname, '../../src/styles/globals.css'), 'utf8');

/** The custom properties of one theme, by name without the leading dashes. */
export type ThemeTokens = ReadonlyMap<string, string>;

function tokensOf(selector: string): ThemeTokens {
  const start = CSS.indexOf(`${selector} {`);
  const block = CSS.slice(start, CSS.indexOf('\n  }', start));
  return new Map([...block.matchAll(/--([\w-]+):\s*([^;]+);/g)].map((match) => [match[1], match[2]]));
}

/** Both themes, named, for `describe.each`. */
export const THEMES: ReadonlyArray<readonly [string, ThemeTokens]> = [
  ['light', tokensOf(':root')],
  ['dark', tokensOf('.dark')],
];

/** A token's colour. */
export function tokenColour(tokens: ThemeTokens, name: string): RGB {
  const value = tokens.get(name);
  if (value === undefined) throw new Error(`no --${name} token`);
  return hslToSRGB(parseHSL(value));
}

/**
 * The colour a Tailwind colour class draws on `surface`: `text-[hsl(var(--x))]`, `bg-[hsl(var(--x)/0.1)]`,
 * or the theme's own `text-x` and `bg-x/10`.
 */
export function classColour(tokens: ThemeTokens, className: string, surface: RGB): RGB {
  const arbitrary = /var\(--([\w-]+)\)\s*(?:\/\s*([\d.]+))?/.exec(className);
  const named = /^(?:text|bg)-([a-z-]+)(?:\/(\d+))?$/.exec(className);
  const token = arbitrary?.[1] ?? named?.[1];
  if (token === undefined) throw new Error(`no colour in "${className}"`);
  const alpha = arbitrary ? Number(arbitrary[2] ?? 1) : Number(named?.[2] ?? 100) / 100;
  const [red, green, blue] = tokenColour(tokens, token);
  const blend = (channel: number, below: number) => channel * alpha + below * (1 - alpha);
  return [blend(red, surface[0]), blend(green, surface[1]), blend(blue, surface[2])];
}
