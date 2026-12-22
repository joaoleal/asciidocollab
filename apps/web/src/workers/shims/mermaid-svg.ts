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
 * A fill or stroke given as `rgba(…)`, in CSS (`fill:rgba(…)`, maybe `!important`) or as an attribute
 * (`fill="rgba(…)`, up to the closing quote).
 */
const PAINT_RGBA_RE = /\b(fill|stroke)(:[ \t]*|=")rgba\(([^()]*)\)([ \t]*!important)?/g;

/** Matches a CSS colour written as `rgba(r, g, b, a)` with plain numbers. */
const RGBA_RE = /rgba\(([^()]*)\)/g;

/** Matches a CSS colour written as `hsl(h, s%, l%)`. */
const HSL_RE = /hsl\(([^()]*)\)/g;

/** Writes three channels between 0 and 255 as `#rrggbb`. */
function toHex(channels: readonly number[]): string {
  return `#${channels.map((channel) => Math.round(Math.min(255, Math.max(0, channel))).toString(16).padStart(2, '0')).join('')}`;
}

/** The numbers in a colour function's arguments, without their percent signs. */
function numbersIn(list: string): number[] {
  return list.split(',').map((part) => Number.parseFloat(part));
}

/**
 * Write mermaid's `rgba(…)` and `hsl(…)` colours as `#rrggbb` for the exported PDF.
 *
 * Prawn-svg reads neither form and paints a colour it cannot read black, so the pale box behind the text on
 * an arrow came out black with the text hidden in it. A translucent fill or stroke keeps its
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

/** Writes the `rgba(…)` and `hsl(…)` colours of one piece of markup as `#rrggbb`. */
function solidifyColorsIn(markup: string): string {
  return markup
    .replaceAll(PAINT_RGBA_RE, (paint, property: string, separator: string, list: string, important: string | undefined) => {
      const values = numbersIn(list);
      if (values.length !== 4 || values.some((value) => Number.isNaN(value))) return paint;
      const hex = toHex(values.slice(0, 3));
      const opacity = Math.min(1, Math.max(0, values[3]));
      if (separator === '="') return `${property}="${hex}" ${property}-opacity="${opacity}`;
      const flag = important ?? '';
      return `${property}${separator}${hex}${flag};${property}-opacity:${opacity}${flag}`;
    })
    .replaceAll(RGBA_RE, (color, list: string) => {
      const values = numbersIn(list);
      if (values.length !== 4 || values.some((value) => Number.isNaN(value))) return color;
      const alpha = Math.min(1, Math.max(0, values[3]));
      return toHex(values.slice(0, 3).map((channel) => channel * alpha + 255 * (1 - alpha)));
    })
    .replaceAll(HSL_RE, (color, list: string) => {
      const values = numbersIn(list);
      if (values.length !== 3 || values.some((value) => Number.isNaN(value))) return color;
      const [hue, saturation, lightness] = [values[0], values[1] / 100, values[2] / 100];
      const reach = saturation * Math.min(lightness, 1 - lightness);
      const channel = (offset: number): number => {
        const position = (((offset + hue / 30) % 12) + 12) % 12;
        return 255 * (lightness - reach * Math.max(-1, Math.min(position - 3, 9 - position, 1)));
      };
      return toHex([channel(0), channel(8), channel(4)]);
    });
}
