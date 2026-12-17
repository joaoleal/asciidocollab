import { ValidationError } from '../../errors/common/validation-error';
import { MAX_NAME_BYTES, exceedsNameLength, unsupportedNameReason } from './name-rules';

// Names that are reserved on Windows (case-insensitive, with or without extension).
// Storing these as filenames on a Windows host silently breaks I/O.
const WINDOWS_RESERVED = /^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(\..*)?$/i;

/**
 * Represents a validated file or folder name (a single path segment, not a full path) that a user
 * picks in the app: by creating, renaming or uploading.
 *
 * It applies the rule every name in a project follows ({@link unsupportedNameReason}), plus what only
 * a new name needs: at most 255 bytes, which the file system would otherwise refuse; no leading or
 * trailing whitespace, which is usually a typing slip and invisible in the file tree; and no Windows
 * device name, which a Windows clone of the repository could not check out. A repository may still
 * bring the last two in.
 */
export class FileName {
  private constructor(private readonly _value: string) {}

  /**
   * Creates a validated FileName from a string.
   *
   * @param value - The raw file name string to validate.
   * @returns A new FileName instance.
   * @throws {ValidationError} If the name is not supported; its message says why, in words a user can act on.
   */
  static create(value: string): FileName {
    const reason = unsupportedNameReason(value);
    if (reason !== null) {
      throw new ValidationError(`This name cannot be used: ${reason}.`);
    }
    if (exceedsNameLength(value)) {
      throw new ValidationError(`This name cannot be used: a name can be at most ${MAX_NAME_BYTES} bytes long.`);
    }
    if (value !== value.trim()) {
      throw new ValidationError('This name cannot be used: a name cannot begin or end with a space.');
    }
    if (WINDOWS_RESERVED.test(value)) {
      throw new ValidationError('This name cannot be used: Windows reserves it for a device.');
    }
    return new FileName(value);
  }

  /**
   * Returns the validated file name string.
   *
   * @returns The raw file name value.
   */
  get value(): string {
    return this._value;
  }

  /**
   * Checks structural equality with another value.
   *
   * @param other - The value to compare against.
   * @returns True if other is a FileName with the same value.
   */
  equals(other: unknown): boolean {
    return other instanceof FileName && this._value === other._value;
  }
}
