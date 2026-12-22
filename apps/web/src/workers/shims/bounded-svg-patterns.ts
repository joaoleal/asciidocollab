/**
 * @file The patterns the SVG post-processing shims run over a diagram or formula the browser just drew.
 * Their worst case is polynomial, which the ReDoS check refuses, but their input is never an unbounded
 * stream: it is one MathJax formula's SVG, or one already-isolated mermaid diagram's SVG, produced in
 * this worker. They live here, apart from the code that uses them, so eslint.config.js can exempt this
 * one file from that check and every other pattern in the shims stays under it.
 */

// Matches the root `<svg>`'s `ex`-based width/height (MathJax emits them adjacent, width then height).
// The scanned input is our own MathJax-produced SVG (bounded), never an attacker-controlled stream, so
// the lazy `[^>]*?` before the dimensions cannot be driven into pathological backtracking here.
export const ROOT_SVG_EX_SIZE_RE = /(<svg\b[^>]*?)\swidth="([\d.]+)ex"\s+height="([\d.]+)ex"/;

/**
 * Any SVG shape element MathJax may draw a real (non-zero-width) stroke with — the enclosure/strike
 * primitives of `menclose`/`\boxed`/`\cancel` (`rect`, `line`, `path`, …). Matched as a whole opening tag
 * so its attributes can be inspected. The scanned input is our own MathJax-produced SVG (bounded), so the
 * `[^>]*` runs cannot be driven into pathological backtracking.
 */
export const STROKE_WIDTH_ELEMENT_RE = /<(rect|line|path|ellipse|circle|polyline|polygon)\b[^>]*\bstroke-width="([^"]+)"[^>]*>/g;

// Matches the root `<svg>` open tag. The scanned input is our own MathJax-produced SVG (bounded), never
// an attacker-controlled stream, so the `[^>]*` run cannot be driven into pathological backtracking.
export const SVG_ROOT_OPEN_RE = /(<svg\b[^>]*>)/;

/**
 * Matches one mermaid per-word inner-label tspan and captures its text. The class attribute is required
 * (so only mermaid's label word-wrappers are touched, never a structural tspan), and the body is `[^<]*`
 * — an inner tspan is a leaf whose text carries no nested markup — so the match is bounded to a single
 * element and the global scan cannot overlap into the next tag (linear time, no backtracking).
 */
// The scanned input is a single already-isolated diagram block's mermaid-rendered SVG (bounded), never
// an unbounded attacker-controlled stream, so the two bounded `[^>]*` runs inside one tag cannot be
// driven into pathological backtracking here.
export const INNER_LABEL_TSPAN_RE = /<tspan\b[^>]*\btext-inner-tspan\b[^>]*>([^<]*)<\/tspan>/g;

/**
 * Matches the places a mermaid SVG writes colours: a whole `<style>` element (mermaid's CSS holds no
 * `<`), or a single tag with its attributes. Label text between tags is never matched, so a colour a
 * label merely names stays as written. Bounded input, as above.
 */
export const STYLE_OR_TAG_RE = /<style\b[^>]*>[^<]*<\/style>|<[^>]*>/g;
