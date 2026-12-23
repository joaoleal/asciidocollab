import { createHash } from 'node:crypto';
import { withUnixLineEndings } from '@asciidocollab/asciidoc-core';

/**
 * Names a version of a text document, as `sha256:<hex>` of its UTF-8 bytes with every line break `\n`.
 * The editor knows one kind of line break and the file keeps its own, so both read the same version of
 * the same text.
 *
 * @param text - The text, with any line breaks.
 * @returns Its version.
 */
export function textVersion(text: string): string {
  return `sha256:${createHash('sha256').update(withUnixLineEndings(text), 'utf8').digest('hex')}`;
}
