import { Block, Html5Converter, Inline } from 'asciidoctor';
import { unambiguousImageTarget } from '../lib/asciidoc/image-source';

/** The attribute that holds a block image's target. */
const TARGET = 'target';
/** The attribute Asciidoctor joins in front of an image target. */
const IMAGES_DIRECTORY = 'imagesdir';

/**
 * The `imagesdir` in effect at a node: its own, else the document's.
 *
 * @param node - The image block or inline image.
 * @returns The folder, or null when none is set.
 */
function imagesDirectoryAt(node: Block | Inline): string | null {
  const directory: unknown = node.getAttribute(IMAGES_DIRECTORY, null, true);
  return typeof directory === 'string' ? directory : null;
}

/**
 * Converts `node` with no `imagesdir` of its own in effect, then puts back what it had, so the joined
 * target handed to Asciidoctor is not joined to the folder a second time.
 *
 * @param node - The image block or inline image.
 * @param convert - Converts the node.
 * @returns The converted HTML.
 */
async function withoutImagesDirectory(node: Block | Inline, convert: () => Promise<string>): Promise<string> {
  const own: unknown = node.hasAttribute(IMAGES_DIRECTORY) ? node.getAttribute(IMAGES_DIRECTORY) : undefined;
  node.setAttribute(IMAGES_DIRECTORY, '');
  try {
    return await convert();
  } finally {
    if (own === undefined) node.removeAttribute(IMAGES_DIRECTORY);
    else node.setAttribute(IMAGES_DIRECTORY, own);
  }
}

/**
 * Asciidoctor's HTML converter, except that an image whose path does not decode is converted with its
 * `%` escaped, so the address in the preview reads back to the target as written and the preview shows
 * the file the editor and the PDF export resolve, or none where they refuse it. The address Asciidoctor
 * writes otherwise encodes only spaces, and `image::50% off%20.png[]` would read back as `50% off .png`.
 */
export class PreviewHtml5Converter extends Html5Converter {
  /**
   * Converts a block image, with its target made unambiguous where it does not decode.
   *
   * @param node - The block image node.
   * @returns The block's HTML.
   */
  override async convert_image(node: unknown): Promise<string> {
    if (!(node instanceof Block)) return super.convert_image(node);
    const target: unknown = node.getAttribute(TARGET);
    if (typeof target !== 'string') return super.convert_image(node);
    const unambiguous = unambiguousImageTarget(target, imagesDirectoryAt(node));
    if (unambiguous === null) return super.convert_image(node);
    return withoutImagesDirectory(node, async () => {
      node.setAttribute(TARGET, unambiguous);
      try {
        return await super.convert_image(node);
      } finally {
        node.setAttribute(TARGET, target);
      }
    });
  }

  /**
   * Converts an inline image, with its target made unambiguous where it does not decode. An icon is
   * not a project file and is left to Asciidoctor.
   *
   * @param node - The inline image node.
   * @returns The inline image's HTML.
   */
  override async convert_inline_image(node: unknown): Promise<string> {
    if (!(node instanceof Inline) || node.type === 'icon' || node.target === null) return super.convert_inline_image(node);
    const { target } = node;
    const unambiguous = unambiguousImageTarget(target, imagesDirectoryAt(node));
    if (unambiguous === null) return super.convert_inline_image(node);
    return withoutImagesDirectory(node, async () => {
      node.target = unambiguous;
      try {
        return await super.convert_inline_image(node);
      } finally {
        node.target = target;
      }
    });
  }
}
