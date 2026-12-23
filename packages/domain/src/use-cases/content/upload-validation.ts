import { SETTING_MAX_UPLOAD_SIZE_BYTES } from '../../constants';
import { UnsupportedMediaTypeError } from '../../errors/content/unsupported-media-type';
import { UploadTooLargeError } from '../../errors/content/upload-too-large';
import type { SystemSettingRepository } from '../../ports/admin/system-setting.repository';
import type { MediaTypeSniffer } from '../../ports/content/media-type-sniffer';
import type { SvgValidator } from '../../ports/content/svg-validator';
import type { Result } from '../../types/result';

/**
 * Media types a binary upload may be kept as. Editable text is kept as a document instead, whatever the
 * uploader called it, and never reaches this list.
 */
export const ALLOWED_UPLOAD_MEDIA_TYPES: ReadonlySet<string> = new Set([
  'image/png',
  'image/jpeg',
  'image/gif',
  'image/webp',
  'image/svg+xml',
  'image/bmp',
  'image/tiff',
  'application/pdf',
  'application/octet-stream',
  'text/plain',
  'text/csv',
]);

/** The SVG media type, whose files are also checked against the safe subset. */
const SVG = 'image/svg+xml';

/** Names every program opens as SVG, whatever type the file was sent as. */
const SVG_NAME = /\.svgz?$/i;

/** What the checks read. */
export interface UploadValidationDependencies {
  /** Tells whether bytes are what their type says. */
  readonly sniffer: MediaTypeSniffer;
  /** Decides whether an SVG uses only the safe subset. */
  readonly svgValidator: SvgValidator;
  /** The administrator's upload limit, when set. */
  readonly settings: Pick<SystemSettingRepository, 'get'>;
  /** The configured upload limit, in bytes. */
  readonly defaultMaxBytes: number;
}

/**
 * Reads a media type without parameters, in lower case.
 *
 * @param mediaType - A declared type such as `Image/SVG+XML; charset=utf-8`.
 * @returns Its essence, such as `image/svg+xml`.
 */
export function mediaTypeEssence(mediaType: string): string {
  return mediaType.split(';')[0].trim().toLowerCase();
}

/**
 * The one check every binary file passes before it is kept, whoever sends it: a person's upload, an agent's
 * upload, a staged asset, a binary replacement and an accepted binary suggestion. The size comes first, so
 * nothing larger than the limit is looked into; then the type must be accepted, the bytes must bear it out,
 * and an SVG, by its type or its name, must use only the safe subset. The file is never changed.
 */
export class UploadValidation {
  /**
   * @param dependencies - The sniffer, the SVG check and where the limit is read.
   */
  constructor(private readonly dependencies: UploadValidationDependencies) {}

  /**
   * Reads the upload limit now: the administrator's when it is a positive number, else the configured one.
   *
   * @returns The limit in bytes.
   * @throws {Error} Only on a storage failure.
   */
  async limitBytes(): Promise<number> {
    const stored = await this.dependencies.settings.get(SETTING_MAX_UPLOAD_SIZE_BYTES);
    const parsed = stored === null || stored.trim() === '' ? Number.NaN : Number(stored);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : this.dependencies.defaultMaxBytes;
  }

  /**
   * Checks a binary file before it is kept.
   *
   * @param mediaType - The type it is declared as.
   * @param bytes - The whole file.
   * @param path - Where it goes, or null while nobody has said; a file named as SVG is checked as one.
   * @returns Success; that it is larger than the limit; or that its type is not accepted, does not match
   *   its bytes, or is an unsafe SVG, with the reasons.
   * @throws {Error} Only on a storage failure.
   */
  async check(mediaType: string, bytes: Uint8Array, path: string | null): Promise<Result<void, UnsupportedMediaTypeError | UploadTooLargeError>> {
    const limit = await this.limitBytes();
    if (bytes.length > limit) return { success: false, error: new UploadTooLargeError(limit) };
    const essence = mediaTypeEssence(mediaType);
    if (!ALLOWED_UPLOAD_MEDIA_TYPES.has(essence)) {
      return { success: false, error: new UnsupportedMediaTypeError([`MIME type '${essence}' is not permitted`]) };
    }
    if (!this.dependencies.sniffer.matches(essence, bytes)) {
      return { success: false, error: new UnsupportedMediaTypeError([`its content is not ${essence}`]) };
    }
    if (essence === SVG || (path !== null && SVG_NAME.test(path))) {
      const verdict = this.dependencies.svgValidator.validate(bytes);
      if (!verdict.safe) return { success: false, error: new UnsupportedMediaTypeError(verdict.reasons) };
    }
    return { success: true, value: undefined };
  }
}
