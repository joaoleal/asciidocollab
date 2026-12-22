import { RENDER_INTRINSIC_ATTRIBUTES } from './render-intrinsics';

/**
 * The attributes the editor decides the HTML preview's conditional regions with, and resolves `{attr}`
 * references in titles against: the renderer's own attributes and the project's render options, with
 * the file's resolved scope over them. Without the first, an `ifdef::backend-html5[]` region the
 * preview shows would read as skipped, and a `{backend}` title would stay unresolved.
 *
 * @param scope - The file's resolved scope: what it inherits and sets (lowercase name → value).
 * @param gating - The renderer's attributes with the project's render options over them, as the
 *   project index gives them; the HTML renderer's alone when no index is known.
 * @returns A new map, the scope winning where both name an attribute.
 */
export function withRenderGating(
  scope: ReadonlyMap<string, string>,
  gating: ReadonlyMap<string, string> = RENDER_INTRINSIC_ATTRIBUTES,
): ReadonlyMap<string, string> {
  return new Map([...gating, ...scope]);
}
