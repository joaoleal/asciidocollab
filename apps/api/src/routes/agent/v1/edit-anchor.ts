import type { EditAnchor } from '@asciidocollab/domain';
import type { TextAnchorInput } from '@asciidocollab/shared';

/**
 * Maps where a change applies from the wire.
 *
 * @param anchor - Lines, a section or the n-th occurrence of a text.
 * @returns The domain's form of it.
 */
export function toEditAnchor(anchor: TextAnchorInput): EditAnchor {
  if ('lines' in anchor) return { kind: 'lines', from: anchor.lines[0], to: anchor.lines[1] };
  if ('section' in anchor) return { kind: 'section', id: anchor.section };
  return { kind: 'occurrence', text: anchor.occurrence.text, n: anchor.occurrence.n };
}
