import { ValidationError } from '../common/validation-error';

/** Returned when an upload is larger than the instance's upload limit. Nothing was stored. */
export class UploadTooLargeError extends ValidationError {
  readonly name = 'UploadTooLargeError';

  /**
   * @param limitBytes - The instance's upload limit now, in bytes.
   */
  constructor(public readonly limitBytes: number) {
    super('File exceeds maximum permitted size');
  }
}
