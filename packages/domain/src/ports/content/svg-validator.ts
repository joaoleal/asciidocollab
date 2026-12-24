/** What checking an SVG found: safe to keep as it is, or refused with every reason found. */
export type SvgVerdict =
  | {
      /** The file uses only the safe subset and is kept byte for byte. */
      readonly safe: true;
    }
  | {
      /** The file is refused and nothing is stored. */
      readonly safe: false;
      /** Why, in words for the uploader, such as `a script element`; at least one. */
      readonly reasons: readonly string[];
    };

/**
 * Decides whether an uploaded SVG uses only a safe subset of SVG: drawing elements and presentation
 * attributes, with no script, no embedded HTML, no event handlers and no link or `url()` that leaves the
 * file. The file is never modified: it is kept as it is or refused.
 */
export interface SvgValidator {
  /**
   * Checks an SVG file.
   *
   * @param bytes - The whole file.
   * @returns Safe, or refused with the reasons; a file that does not parse as strict XML is refused.
   */
  validate(bytes: Uint8Array): SvgVerdict;
}
