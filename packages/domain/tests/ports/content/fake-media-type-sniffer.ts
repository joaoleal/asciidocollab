import type { MediaTypeSniffer } from '../../../src/ports/content/media-type-sniffer';

/**
 * Takes every file for what it says it is, unless a test names the types or the bytes it should not
 * believe; records what it was asked so a test sees that a path sniffed at all.
 */
export class FakeMediaTypeSniffer implements MediaTypeSniffer {
  private readonly refusedTypes = new Set<string>();
  private readonly refusedTexts = new Set<string>();
  /** Every type asked about, in order. */
  readonly asked: string[] = [];

  /**
   * Makes every file declared as this type a mismatch.
   *
   * @param mediaType - The declared type to disbelieve.
   */
  refuseType(mediaType: string): void {
    this.refusedTypes.add(mediaType);
  }

  /**
   * Makes these exact bytes a mismatch whatever they are declared as.
   *
   * @param text - The bytes, as UTF-8 text.
   */
  refuseBytes(text: string): void {
    this.refusedTexts.add(text);
  }

  /** @inheritdoc */
  matches(mediaType: string, bytes: Uint8Array): boolean {
    this.asked.push(mediaType);
    return !this.refusedTypes.has(mediaType) && !this.refusedTexts.has(Buffer.from(bytes).toString('utf8'));
  }
}
