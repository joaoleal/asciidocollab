import { ValidationError } from '../../errors/common/validation-error';
import { unsupportedNameReason } from './name-rules';

const TRAVERSAL = /(^|\/|\\)(\.\.|\.)(\/|\\|$)/;

/**
 * Represents a file path with security validation.
 * Enforces that the path starts with '/', prevents path traversal sequences
 * (e.g. '..', '.'), and holds only names {@link unsupportedNameReason} accepts: any script, spaces and
 * punctuation such as `@`, `%`, `#` or brackets, but no backslash, control character or text-direction
 * override.
 */
export class FilePath {
  private constructor(private readonly _value: string) {}

  /**
   * Creates a new FilePath instance after validating the input.
   * Validates that the path starts with '/', contains no path traversal
   * sequences, and that every name along it is a supported one.
   * 
   * @param value - The file path string to validate and wrap.
   * @returns A new FilePath instance.
   * @throws {ValidationError} If the value fails any path validation check.
   */
  static create(value: string): FilePath {
    if (!value || !value.startsWith('/')) {
      throw new ValidationError(`Invalid FilePath: must start with /. Got: ${value}`);
    }
    if (TRAVERSAL.test(value)) {
      throw new ValidationError(`Invalid FilePath: path traversal sequences not allowed. Got: ${value}`);
    }
    for (const segment of value.split('/')) {
      if (segment === '') continue;
      const reason = unsupportedNameReason(segment);
      if (reason !== null) {
        throw new ValidationError(`Invalid FilePath: ${reason}. Got: ${JSON.stringify(value)}`);
      }
    }
    return new FilePath(value);
  }

  /** @returns The raw file path string. */
  get value(): string {
    return this._value;
  }

  /**
   * Compares this FilePath with another value for equality.
   * 
   * @param other - The value to compare against.
   * @returns True if both are FilePath instances with the same value.
   */
  equals(other: unknown): boolean {
    return other instanceof FilePath && this._value === other._value;
  }
}
