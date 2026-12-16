import { act, renderHook } from '@testing-library/react';
import { DIFF_VIEW_MODE_STORAGE_KEY, useDiffViewMode } from '@/hooks/use-diff-view-mode';

beforeEach(() => {
  localStorage.clear();
});

describe('useDiffViewMode', () => {
  test('starts side by side when nothing was remembered', () => {
    const { result } = renderHook(() => useDiffViewMode());
    expect(result.current[0]).toBe('split');
  });

  test('restores the mode remembered from an earlier visit', () => {
    localStorage.setItem(DIFF_VIEW_MODE_STORAGE_KEY, 'unified');
    const { result } = renderHook(() => useDiffViewMode());
    expect(result.current[0]).toBe('unified');
  });

  test('ignores a remembered value that is not a mode', () => {
    localStorage.setItem(DIFF_VIEW_MODE_STORAGE_KEY, 'sideways');
    const { result } = renderHook(() => useDiffViewMode());
    expect(result.current[0]).toBe('split');
  });

  test('remembers a change for the next visit', () => {
    const { result } = renderHook(() => useDiffViewMode());
    act(() => result.current[1]('unified'));

    expect(result.current[0]).toBe('unified');
    expect(localStorage.getItem(DIFF_VIEW_MODE_STORAGE_KEY)).toBe('unified');
  });

  test('still switches when storage refuses the write', () => {
    const setItem = jest.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('quota exceeded');
    });
    const { result } = renderHook(() => useDiffViewMode());
    act(() => result.current[1]('unified'));

    expect(result.current[0]).toBe('unified');
    setItem.mockRestore();
  });
});
