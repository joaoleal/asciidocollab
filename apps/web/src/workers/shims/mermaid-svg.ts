/**
 * Post-process a mermaid-rendered SVG so the downstream PDF renderer (prawn-svg, inside the Ruby wasm
 * engine) draws its text labels correctly.
 *
 * Mermaid (with `htmlLabels: false`) emits each label as NESTED tspans, using one "row" tspan per
 * wrapped line, each holding one `text-inner-tspan` per word. For example, a `Square Rect` label becomes
 * a `text-outer-tspan row` tspan (carrying the `x`/`dy`/`text-anchor` position) that contains two
 * `text-inner-tspan` children, one for `Square` and one for `Rect`.
 *
 * A browser flows those inner tspans inline (so the HTML preview renders "Square Rect" correctly), but
 * prawn-svg positions every inner tspan at the row's anchor `x` instead of advancing — so the words pile
 * up at the same spot and interleave ("Square" + "Rect" → "SRqeucatre"). This is why the on-screen
 * preview looks right while the embedded PDF diagram text is mangled.
 *
 * The fix unwraps the per-word inner tspans, leaving each row tspan holding its text directly (one run
 * prawn-svg positions once). The whitespace mermaid places BETWEEN the inner tspans lives in text nodes
 * outside them, so it survives — the label still reads "Square Rect". Multi-line labels keep their
 * separate row tspans (and their `dy` line advance), so wrapped labels still stack. Vector text is
 * preserved — nothing is rasterized.
 *
 * This is a pure string transform (no DOM), so it runs identically on every path the mermaid shim takes
 * — the browser main-thread pre-pass, a worker, and the Node parity harness — which is what keeps the
 * committed reference SVG byte-identical to what the app renders. It relies only on mermaid's stable
 * emitted markup: an inner tspan is a leaf carrying its class and word text and never contains a nested
 * `<` (mermaid escapes label text), so a single non-overlapping regex removes each wrapper in linear time.
 * It runs only on the PDF path (the shim); the on-screen preview keeps mermaid's native output untouched.
 */

import { INNER_LABEL_TSPAN_RE, STYLE_OR_TAG_RE } from './bounded-svg-patterns';

/**
 * Flatten mermaid's nested per-word label tspans into one text run per row so prawn-svg lays the text
 * out correctly in the exported PDF. Returns the SVG unchanged when it carries no such inner tspans.
 *
 * @param svg - The mermaid-rendered SVG markup.
 * @returns The SVG with each label's inner per-word tspans unwrapped to their text (spacing preserved).
 */
export function flattenMermaidLabelTspans(svg: string): string {
  if (!svg.includes('text-inner-tspan')) {
    return svg;
  }
  return svg.replaceAll(INNER_LABEL_TSPAN_RE, (_whole, text: string) => text);
}

/**
 * A fill or stroke written in CSS with a colour function prawn-svg cannot read (`fill:rgba(…)`, maybe
 * `!important`), in a `<style>` element or a `style` attribute.
 */
const CSS_PAINT_RE = /(?<![\w-])(fill|stroke)(:[ \t]*)(rgba|hsla?)\(([^()]*)\)([ \t]*!important)?/g;

/** A fill attribute written with such a colour function, and its own opacity attribute. */
const FILL_ATTRIBUTE_RE = /(?<=\s)fill="(rgba|hsla?)\(([^()]*)\)"/;
const FILL_OPACITY_ATTRIBUTE_RE = /(?<=\s)fill-opacity="([^"]*)"/;

/** A stroke attribute written with such a colour function, and its own opacity attribute. */
const STROKE_ATTRIBUTE_RE = /(?<=\s)stroke="(rgba|hsla?)\(([^()]*)\)"/;
const STROKE_OPACITY_ATTRIBUTE_RE = /(?<=\s)stroke-opacity="([^"]*)"/;

/** Any other colour written with such a function. */
const COLOR_FUNCTION_RE = /\b(rgba|hsla?)\(([^()]*)\)/g;

/** A colour as `#rrggbb` and the alpha it was written with (1 when none). */
interface ReadColor {
  readonly hex: string;
  readonly alpha: number;
}

/** Clamps a value to the range from 0 to 1. */
function unit(value: number): number {
  return Math.min(1, Math.max(0, value));
}

/** Writes three channels between 0 and 255 as `#rrggbb`. */
function toHex(channels: readonly number[]): string {
  return `#${channels.map((channel) => Math.round(Math.min(255, Math.max(0, channel))).toString(16).padStart(2, '0')).join('')}`;
}

/** The red, green and blue channels of an HSL colour, from 0 to 255. */
function hslChannels(hue: number, saturation: number, lightness: number): number[] {
  const reach = saturation * Math.min(lightness, 1 - lightness);
  const channel = (offset: number): number => {
    const position = (((offset + hue / 30) % 12) + 12) % 12;
    return 255 * (lightness - reach * Math.max(-1, Math.min(position - 3, 9 - position, 1)));
  };
  return [channel(0), channel(8), channel(4)];
}

/**
 * Reads `rgba(r, g, b, a)`, `hsl(h, s%, l%)` or `hsla(h, s%, l%, a)` with plain numbers; an alpha may
 * be a fraction or a percentage.
 *
 * @returns The colour, or null for anything else (a `var(…)`, a missing argument).
 */
function readColor(name: string, list: string): ReadColor | null {
  const parts = list.split(',').map((part) => part.trim());
  if (parts.length !== (name === 'hsl' ? 3 : 4)) return null;
  const numbers = parts.map((part) => Number.parseFloat(part));
  if (numbers.some((value) => Number.isNaN(value))) return null;
  const alpha = parts.length === 4 ? unit(parts[3].endsWith('%') ? numbers[3] / 100 : numbers[3]) : 1;
  const channels = name === 'rgba' ? numbers.slice(0, 3) : hslChannels(numbers[0], numbers[1] / 100, numbers[2] / 100);
  return { hex: toHex(channels), alpha };
}

/**
 * Write mermaid's `rgba(…)`, `hsl(…)` and `hsla(…)` colours as `#rrggbb` for the exported PDF.
 *
 * Prawn-svg reads none of these forms and paints a colour it cannot read black, so the pale box behind
 * the text on an arrow came out black with the text hidden in it. A translucent fill or stroke keeps its
 * transparency as `fill-opacity` or `stroke-opacity`, which prawn-svg reads, so what lies under it
 * still shows; any other translucent colour becomes what it looks like over the white page. A colour
 * that does not parse is left as it is, and so is a colour a label's text names.
 *
 * @param svg - The mermaid-rendered SVG markup.
 * @returns The SVG with those colours in hexadecimal.
 */
export function solidifyMermaidColors(svg: string): string {
  return svg.replaceAll(STYLE_OR_TAG_RE, solidifyColorsIn);
}

/**
 * Writes one paint attribute's colour as hex, its alpha as the matching opacity attribute: multiplied
 * into the one the tag already has, since a second attribute of the same name is an XML error.
 */
function solidifyPaintAttribute(tag: string, property: string, paint: RegExp, opacity: RegExp): string {
  const match = paint.exec(tag);
  const color = match === null ? null : readColor(match[1], match[2]);
  if (match === null || color === null) return tag;
  const existing = opacity.exec(tag);
  if (existing === null) return tag.replace(paint, `${property}="${color.hex}" ${property}-opacity="${color.alpha}"`);
  const prior = Number.parseFloat(existing[1]);
  const combined = Number.isNaN(prior) ? color.alpha : unit(prior) * color.alpha;
  return tag.replace(paint, `${property}="${color.hex}"`).replace(opacity, `${property}-opacity="${combined}"`);
}

/** Writes the colours of one `<style>` element or tag as `#rrggbb`. */
function solidifyColorsIn(markup: string): string {
  const css = markup.replaceAll(CSS_PAINT_RE, (paint, property: string, separator: string, name: string, list: string, important: string | undefined) => {
    const color = readColor(name, list);
    if (color === null) return paint;
    const flag = important ?? '';
    if (name === 'hsl') return `${property}${separator}${color.hex}${flag}`;
    return `${property}${separator}${color.hex}${flag};${property}-opacity:${color.alpha}${flag}`;
  });
  const painted = markup.startsWith('<style')
    ? css
    : solidifyPaintAttribute(
      solidifyPaintAttribute(css, 'fill', FILL_ATTRIBUTE_RE, FILL_OPACITY_ATTRIBUTE_RE),
      'stroke',
      STROKE_ATTRIBUTE_RE,
      STROKE_OPACITY_ATTRIBUTE_RE,
    );
  return painted.replaceAll(COLOR_FUNCTION_RE, (written, name: string, list: string) => {
    const color = readColor(name, list);
    if (color === null) return written;
    if (color.alpha === 1) return color.hex;
    const channels = [1, 3, 5].map((start) => Number.parseInt(color.hex.slice(start, start + 2), 16));
    return toHex(channels.map((channel) => channel * color.alpha + 255 * (1 - color.alpha)));
  });
}
