/* @jest-environment jsdom */
/**
 * Persistence tests for the `previewPanelOpen` client-only preference: a new user sees the preview,
 * a user who closes it finds it closed next time, and the choice never leaks into an account PUT.
 * Mirrors the infrastructure of use-editor-preferences.comments-panel.test.ts.
 */
import { renderHook, act, waitFor } from '@testing-library/react';
import { useEditorPreferences } from '@/hooks/use-editor-preferences';

const mockFetch = jest.fn();
globalThis.fetch = mockFetch;

/**
 * The slice of `Storage` these specs drive. Named so the double's `getItem` can refer back to its own
 * `store` — an unannotated object literal that references itself is inferred as `any`.
 */
interface MockStorage {
  store: Record<string, string>;
  getItem: jest.Mock<string | null, [key: string]>;
  setItem: jest.Mock<void, [key: string, value: string]>;
  removeItem: jest.Mock<void, [key: string]>;
  clear: jest.Mock<void, []>;
}

const mockLocalStorage: MockStorage = {
  store: {} as Record<string, string>,
  getItem: jest.fn((key: string) => mockLocalStorage.store[key] ?? null),
  setItem: jest.fn((key: string, value: string) => { mockLocalStorage.store[key] = value; }),
  removeItem: jest.fn((key: string) => { delete mockLocalStorage.store[key]; }),
  clear: jest.fn(() => { mockLocalStorage.store = {}; }),
};
Object.defineProperty(globalThis, 'localStorage', { value: mockLocalStorage, writable: true });

beforeEach(() => {
  jest.useFakeTimers();
  mockFetch.mockReset();
  mockLocalStorage.clear();
  // A page session of this tab's own: the record of what the account has not been told (see
  // `readUnsaved`) lives in sessionStorage and outlives a mount on purpose, so each test has to start
  // from a tab that owes nothing rather than from whatever the test before it left armed.
  sessionStorage.clear();
  mockFetch.mockReturnValue(new Promise(() => {}));
});

afterEach(() => {
  jest.useRealTimers();
});

const LS_KEY = 'asciidocollab:editor-preferences';

test('the preview panel is open for a user with nothing stored', () => {
  const { result } = renderHook(() => useEditorPreferences());
  expect(result.current.previewPanelOpen).toBe(true);
});

test('the preview style for a user with nothing stored is the Print style', () => {
  const { result } = renderHook(() => useEditorPreferences());
  expect(result.current.previewStyle).toBe('print');
});

test('closing the panel is remembered: a new hook instance reads it back closed', () => {
  const { result: first, unmount } = renderHook(() => useEditorPreferences());
  act(() => first.current.setPreviewPanelOpen(false));
  expect(first.current.previewPanelOpen).toBe(false);
  expect(JSON.parse(mockLocalStorage.store[LS_KEY] ?? '{}')).toHaveProperty('previewPanelOpen', false);
  unmount();

  const { result: second } = renderHook(() => useEditorPreferences());
  expect(second.current.previewPanelOpen).toBe(false);
});

test('reopening the panel is remembered too', () => {
  mockLocalStorage.store[LS_KEY] = JSON.stringify({ previewPanelOpen: false });
  const { result: first, unmount } = renderHook(() => useEditorPreferences());
  expect(first.current.previewPanelOpen).toBe(false);
  act(() => first.current.setPreviewPanelOpen(true));
  unmount();

  const { result: second } = renderHook(() => useEditorPreferences());
  expect(second.current.previewPanelOpen).toBe(true);
});

test('a stored value that is not a boolean falls back to open', () => {
  mockLocalStorage.store[LS_KEY] = JSON.stringify({ previewPanelOpen: 'no' });
  const { result } = renderHook(() => useEditorPreferences());
  expect(result.current.previewPanelOpen).toBe(true);
});

test('the account answer never closes or opens the panel', async () => {
  mockLocalStorage.store[LS_KEY] = JSON.stringify({ previewPanelOpen: false });
  // The font size is there to show the answer HAS been merged by the time the panel is checked.
  mockFetch.mockResolvedValue({ ok: true, json: () => Promise.resolve({ fontSize: 20, theme: 'default', previewPanelOpen: true }) });

  const { result } = renderHook(() => useEditorPreferences());
  await waitFor(() => expect(result.current.fontSize).toBe(20));

  expect(result.current.previewPanelOpen).toBe(false);
});

test('no account PUT ever carries previewPanelOpen (client-only guarantee)', async () => {
  mockFetch.mockResolvedValue({ ok: true, json: () => Promise.resolve({}) });

  const { result } = renderHook(() => useEditorPreferences());
  act(() => result.current.setPreviewPanelOpen(false));
  // Trigger a PUT by changing a server-synced preference.
  act(() => result.current.setFontSize(16));

  await act(async () => {
    jest.advanceTimersByTime(600);
    await Promise.resolve();
  });

  const putCalls = mockFetch.mock.calls.filter(
    (c: unknown[]) => (c[1] as { method?: string })?.method === 'PUT',
  );
  expect(putCalls.length).toBeGreaterThan(0);
  for (const putCall of putCalls) {
    const body = JSON.parse((putCall[1] as { body: string }).body) as Record<string, unknown>;
    expect(body).not.toHaveProperty('previewPanelOpen');
  }
});
