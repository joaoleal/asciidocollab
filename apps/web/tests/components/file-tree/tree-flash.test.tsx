import { act, renderHook } from '@testing-library/react';
import { FLASH_WAIT_MS, useTreeFlashState } from '@/components/file-tree/tree-flash';

describe('useTreeFlashState', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  test('flashes one row at a time: a newer flash replaces the older', () => {
    const { result } = renderHook(() => useTreeFlashState());
    act(() => result.current.flash('a'));
    act(() => result.current.flash('b'));
    expect(result.current.flashing).toBe('b');
    act(() => result.current.settle('a'));
    expect(result.current.flashing).toBe('b');
    act(() => result.current.settle('b'));
    expect(result.current.flashing).toBeNull();
  });

  test('gives up on a row that never appears', () => {
    const { result } = renderHook(() => useTreeFlashState());
    act(() => result.current.flash('hidden'));
    act(() => jest.advanceTimersByTime(FLASH_WAIT_MS - 1));
    expect(result.current.flashing).toBe('hidden');
    act(() => jest.advanceTimersByTime(1));
    expect(result.current.flashing).toBeNull();
  });
});
