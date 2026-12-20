import { TOOLBAR_ROWS_VALUES, isToolbarRowsValue } from '@asciidocollab/primitives';
import type { ToolbarRowsValue } from '@asciidocollab/primitives';
import type { Result } from '../../types/result';
import { ValidationError } from '../../errors/common/validation-error';
import { DEFAULT_TOOLBAR_ROWS } from '../../constants/editor-preferences';

export type { ToolbarRowsValue } from '@asciidocollab/primitives';

/** Validated per-user count of rows the editor's toolbar ribbon occupies (one or two). */
export class ToolbarRows {
  private constructor(public readonly value: ToolbarRowsValue) {}

  /**
   * Parses a raw number into a ToolbarRows, returning a failure result outside the supported set.
   *
   * @param raw - The raw row count to validate; fractions and counts other than 1 or 2 fail.
   * @returns A Result containing the ToolbarRows on success, or a ValidationError on failure.
   */
  static parse(raw: number): Result<ToolbarRows, ValidationError> {
    if (isToolbarRowsValue(raw)) {
      return { success: true, value: new ToolbarRows(raw) };
    }
    return {
      success: false,
      error: new ValidationError(`Invalid toolbar rows: ${raw}. Must be one of: ${TOOLBAR_ROWS_VALUES.join(', ')}`),
    };
  }

  /**
   * Returns the layout a user who never chose one gets: two lines of tools.
   *
   * @returns A ToolbarRows holding the two-row count.
   */
  static default(): ToolbarRows {
    return new ToolbarRows(DEFAULT_TOOLBAR_ROWS);
  }

  /**
   * Parses a raw value, falling back to the default when it is absent or outside the set.
   * Used at persistence boundaries where a corrupt stored value must not break a read.
   *
   * @param raw - The raw row count, possibly null, undefined or out of range.
   * @returns A valid ToolbarRows: the parsed value or the default.
   */
  static parseOrDefault(raw: number | null | undefined): ToolbarRows {
    if (raw == null) {
      return ToolbarRows.default();
    }
    const parsed = ToolbarRows.parse(raw);
    return parsed.success ? parsed.value : ToolbarRows.default();
  }

  /**
   * Whether `other` is a ToolbarRows holding the same row count.
   *
   * @param other - Any value; only a ToolbarRows can be equal.
   * @returns `true` for a ToolbarRows with the same count, `false` otherwise.
   */
  equals(other: unknown): boolean {
    return other instanceof ToolbarRows && this.value === other.value;
  }
}
