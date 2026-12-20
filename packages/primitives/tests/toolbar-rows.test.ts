import { TOOLBAR_ROWS_VALUES, isToolbarRowsValue } from '../src/toolbar-rows';

describe('toolbar row counts', () => {
  it('publishes the one-row and two-row layouts, one row first', () => {
    expect(TOOLBAR_ROWS_VALUES).toEqual([1, 2]);
  });

  it('recognises every count it publishes', () => {
    for (const count of TOOLBAR_ROWS_VALUES) {
      expect(isToolbarRowsValue(count)).toBe(true);
    }
  });

  it('rejects counts outside the set', () => {
    expect(isToolbarRowsValue(0)).toBe(false);
    expect(isToolbarRowsValue(3)).toBe(false);
    expect(isToolbarRowsValue(-1)).toBe(false);
  });

  it('rejects fractions and non-finite numbers', () => {
    expect(isToolbarRowsValue(1.5)).toBe(false);
    expect(isToolbarRowsValue(Number.NaN)).toBe(false);
    expect(isToolbarRowsValue(Number.POSITIVE_INFINITY)).toBe(false);
    expect(isToolbarRowsValue('2')).toBe(false);
    expect(isToolbarRowsValue(null)).toBe(false);
  });
});
