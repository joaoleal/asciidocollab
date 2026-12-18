import { stripSoftDefault } from '@asciidocollab/shared';

/**
 * The project's render options as the attribute values a document starts from, with the `@`
 * soft-default marker the render engines read taken off. The engines are handed the marked values and
 * let any document line replace them; a reader that resolves a target itself (an `image::` path under
 * the project's `imagesdir`) needs the value, and layers the document's own lines on top.
 *
 * @param attributes - The resolved render attributes (name → value, each ending in the `@` marker).
 * @returns Lowercase name → value without the marker.
 */
export function renderOptionAttributes(attributes: Readonly<Record<string, string>>): ReadonlyMap<string, string> {
  return new Map(Object.entries(attributes).map(([name, value]) => [name.toLowerCase(), stripSoftDefault(value)]));
}
