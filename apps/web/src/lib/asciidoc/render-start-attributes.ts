/**
 * @file The attributes in effect at the top of a document, per renderer. The renders and every check
 * that expands the same includes on its own take them from here, so a conditional region opens in the
 * check exactly when it opens in the render. The two renderers differ: `ifdef::backend-html5[]` opens
 * in the HTML preview alone, `ifdef::backend-pdf[]` in the PDF alone.
 */

import { apiAttributeSeed } from '@asciidocollab/asciidoc-core';
import { SOFT_DEFAULT_SUFFIX } from '@asciidocollab/shared';
import { PDF_RENDER_INTRINSIC_ATTRIBUTES, RENDER_INTRINSIC_ATTRIBUTES } from './render-intrinsics';

/**
 * The attributes the HTML render hands to Asciidoctor.
 *
 * `stem` is on by default, so an author who writes `stem:[…]` sees math without the `:stem:` header.
 * Its value is empty and overridable: a document or an inherited scope can pick a notation or turn it
 * off with `:stem!:`. `showtitle` renders the title in embedded output, and nothing overrides it.
 *
 * @param projectAttributes - The project's render options, each ending in the `@` marker.
 * @param inherited - What the document inherits from the files that include it, marked the same way.
 * @returns Attribute name → value, soft defaults still marked.
 */
export function htmlRenderAttributes(
  projectAttributes: Readonly<Record<string, string>> = {},
  inherited: Readonly<Record<string, string>> = {},
): Record<string, string> {
  return { ...projectAttributes, stem: SOFT_DEFAULT_SUFFIX, ...inherited, showtitle: '' };
}

/**
 * The seed for expanding a document's includes as the HTML render does: what Asciidoctor sets by
 * itself, under the attributes it is handed.
 *
 * @param renderAttributes - The output of {@link htmlRenderAttributes}.
 * @returns Attribute name → value, without the `@` marker.
 */
export function htmlIncludeSeed(renderAttributes: Readonly<Record<string, string>>): ReadonlyMap<string, string> {
  return new Map([...RENDER_INTRINSIC_ATTRIBUTES, ...apiAttributeSeed(renderAttributes)]);
}

/**
 * The attributes a PDF render hands to Asciidoctor. They override the document's header, so what the
 * PDF backend sets is the PDF set and never the HTML one, whose `doctype: article` turned every book
 * into an article.
 *
 * @param rootAttributes - The attributes of the document the render starts from.
 * @returns Attribute name → value, soft defaults still marked.
 */
export function pdfRenderAttributes(rootAttributes: ReadonlyMap<string, string>): Map<string, string> {
  return new Map([...PDF_RENDER_INTRINSIC_ATTRIBUTES, ...rootAttributes]);
}

/**
 * The seed for expanding a document's includes as the PDF render does.
 *
 * @param rootAttributes - The attributes of the document the render starts from.
 * @returns Attribute name → value, without the `@` marker.
 */
export function pdfIncludeSeed(rootAttributes: ReadonlyMap<string, string>): ReadonlyMap<string, string> {
  return apiAttributeSeed(Object.fromEntries(pdfRenderAttributes(rootAttributes)));
}
