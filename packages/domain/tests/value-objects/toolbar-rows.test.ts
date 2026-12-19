import { ToolbarRows } from '../../src/value-objects/editor/toolbar-rows';
import { ValidationError } from '../../src/errors/common/validation-error';

describe('ToolbarRows', () => {
  test.each([1, 2])('parse(%p) succeeds and keeps the count', (raw) => {
    const result = ToolbarRows.parse(raw);
    expect(result.success).toBe(true);
    if (result.success) expect(result.value.value).toBe(raw);
  });

  test.each([0, 3, -1, 1.5, Number.NaN])('parse(%p) fails with a ValidationError', (raw) => {
    const result = ToolbarRows.parse(raw);
    expect(result.success).toBe(false);
    if (!result.success) expect(result.error).toBeInstanceOf(ValidationError);
  });

  test('a user who never chose a layout gets two rows', () => {
    expect(ToolbarRows.default().value).toBe(2);
    expect(ToolbarRows.parseOrDefault(undefined).value).toBe(2);
    expect(ToolbarRows.parseOrDefault(null).value).toBe(2);
  });

  test('a stored count outside the set falls back to two rows rather than failing', () => {
    expect(ToolbarRows.parseOrDefault(0).value).toBe(2);
    expect(ToolbarRows.parseOrDefault(7).value).toBe(2);
  });

  test('a stored count inside the set resolves to that count', () => {
    expect(ToolbarRows.parseOrDefault(1).value).toBe(1);
    expect(ToolbarRows.parseOrDefault(2).value).toBe(2);
  });
});
