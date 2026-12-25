import type { TextRange } from '@asciidocollab/asciidoc-core';

/**
 * What stands before the name in everything a scan finds: the name of a macro, or opening brackets. It
 * may read like the name itself, as in `xref:ref[]` or `anchor:anchor[]`.
 */
const BEFORE_NAME = /^\s*(?:(?:xref|anchor):|(?:image|include)::?|<<|\[+#?|\{set:|\{|:)/;

/**
 * Finds the name, id or path in a definition or reference.
 *
 * @param content - The file's text.
 * @param range - Where the definition or reference is.
 * @param name - The name it holds, as the scan gives it.
 * @returns Where the name is, or null when it is not written there like that.
 */
export function rangeOfName(content: string, range: TextRange, name: string): TextRange | null {
  const found = content.slice(range.from, range.to);
  const at = found.indexOf(name, BEFORE_NAME.exec(found)?.[0].length ?? 0);
  return at === -1 ? null : { from: range.from + at, to: range.from + at + name.length };
}
