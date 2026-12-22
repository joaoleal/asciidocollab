import { act, renderHook } from '@testing-library/react';
import { useDelayedFlag } from '@/hooks/use-delayed-flag';

describe('useDelayedFlag', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  test('never turns on for work that ends before the delay', () => {
    const { result, rerender } = renderHook(({ on }) => useDelayedFlag(on, 300, 400), { initialProps: { on: true } });
    act(() => jest.advanceTimersByTime(299));
    expect(result.current).toBe(false);
    rerender({ on: false });
    act(() => jest.advanceTimersByTime(1000));
    expect(result.current).toBe(false);
  });

  test('turns on once the work outlasts the delay', () => {
    const { result } = renderHook(() => useDelayedFlag(true, 300, 400));
    expect(result.current).toBe(false);
    act(() => jest.advanceTimersByTime(300));
    expect(result.current).toBe(true);
  });

  test('stays on for the minimum time when the work ends just after it appeared', () => {
    const { result, rerender } = renderHook(({ on }) => useDelayedFlag(on, 300, 400), { initialProps: { on: true } });
    act(() => jest.advanceTimersByTime(320));
    rerender({ on: false });
    act(() => jest.advanceTimersByTime(379));
    expect(result.current).toBe(true);
    act(() => jest.advanceTimersByTime(1));
    expect(result.current).toBe(false);
  });

  test('turns off at once when it has already been on for the minimum time', () => {
    const { result, rerender } = renderHook(({ on }) => useDelayedFlag(on, 300, 400), { initialProps: { on: true } });
    act(() => jest.advanceTimersByTime(1000));
    rerender({ on: false });
    act(() => jest.advanceTimersByTime(0));
    expect(result.current).toBe(false);
  });
});
