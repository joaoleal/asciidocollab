/**
 * Tells whether a file's bytes are what its declared media type says. An upload is stored under the type
 * it declares, so a type that its bytes do not bear out (HTML named `.png`, an executable sent as a PDF)
 * is refused instead of being kept and served under a false name.
 */
export interface MediaTypeSniffer {
  /**
   * Checks the bytes against the declared type.
   *
   * @param mediaType - The type the uploader declared, such as `image/png`, without parameters.
   * @param bytes - The whole file.
   * @returns True when the bytes carry the type's signature (or, for text types, are valid UTF-8 text);
   *   false for a mismatch and for a type the sniffer does not know.
   */
  matches(mediaType: string, bytes: Uint8Array): boolean;
}
