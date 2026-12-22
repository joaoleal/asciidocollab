import { ValidationError } from '../common/validation-error';

/**
 * Returned when an upload's declared media type is not accepted, does not match the file's bytes, or is an
 * SVG outside the safe subset. Nothing was stored, and the file was not changed.
 */
export class UnsupportedMediaTypeError extends ValidationError {
  readonly name = 'UnsupportedMediaTypeError';

  /**
   * @param reasons - Why, in words for the uploader; at least one.
   */
  constructor(public readonly reasons: readonly string[]) {
    super(`The file was refused: ${reasons.join('; ')}`);
  }
}
