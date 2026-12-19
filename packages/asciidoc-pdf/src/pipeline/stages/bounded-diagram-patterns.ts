/**
 * @file The patterns the diagram stage runs over one diagram block's authored source. Their worst case
 * is quadratic, which the ReDoS check refuses, but their input is one already-isolated block, never an
 * unbounded stream, and a linear rewrite is impossible in JavaScript without atomic groups and would
 * change what they match. They live here, apart from the stage, so eslint.config.js can exempt this one
 * file from that check and every other pattern in the stage stays under it.
 */

/**
 * Mermaid's one remote-fetch vector from source text: an `<img src="…">` HTML embed inside a node label.
 * With HTML labels enabled the browser retrieves that `src`, so a remote one must be skipped. A URL that
 * merely appears as label TEXT (not inside an `<img src>`) is drawn inertly and fetched by nothing, so it
 * is not matched here.
 */
export const MERMAID_IMG_SRC_RE = /<img\b[^>]*\bsrc\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi;

/**
 * Recognise a PlantUML body that actually wraps Graphviz/DOT — a `digraph`/`graph { … }` definition or
 * a `!include` of a DOT file — so the skip diagnostic can point at the offline `graphviz` engine (which
 * renders that same source) rather than at mermaid.
 */
export const PLANTUML_DOT_HINT_RE = /\bdigraph\b|\bgraph\s+[^\n{]*\{|^\s*!include\b/im;
