import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { EditorView } from '@codemirror/view';
import { AUTOSAVE_DEBOUNCE_MS, OFFLINE_QUEUE_KEY_PREFIX } from '@/lib/editor-config';
import { ThemeEditor } from '@/components/theme-editor/theme-editor';

// Autosave is the real one: what is under test is that the draft it keeps reaches the author again.
jest.mock('@/components/theme-editor/use-theme-preview', () => ({
  useThemePreview: () => ({ isRendering: false, diagnostics: [] }),
}));
jest.mock('@/components/pdf-preview-panel', () => ({ PdfPreviewPanel: () => null }));
jest.mock('@/hooks/use-editor-preferences', () => ({
  useEditorPreferences: () => ({
    fontSize: 14,
    theme: 'default',
    softWrap: true,
    minimapEnabled: false,
    toolbarRows: 2,
    spellIgnore: [],
    spellcheckEnabled: true,
    setFontSize: jest.fn(),
    setTheme: jest.fn(),
    setSoftWrap: jest.fn(),
    setMinimapEnabled: jest.fn(),
    setToolbarRows: jest.fn(),
  }),
}));

const DRAFT_KEY = `${OFFLINE_QUEUE_KEY_PREFIX}theme-1`;
const SAVED = 'base:\n  font-size: 10';
const DRAFT = 'base:\n  font-size: 12';
const OFFER = 'An unsaved draft was recovered.';

const mockFetch = jest.fn();
const originalFetch = globalThis.fetch;

beforeEach(() => {
  jest.useFakeTimers();
  localStorage.clear();
  mockFetch.mockReset();
  mockFetch.mockResolvedValue({ ok: true, status: 204, headers: { get: () => '"v2"' } });
  globalThis.fetch = mockFetch;
});

afterEach(() => {
  jest.useRealTimers();
  globalThis.fetch = originalFetch;
});

function openTheme(overrides: Partial<React.ComponentProps<typeof ThemeEditor>> = {}) {
  const { container } = render(
    <ThemeEditor
      content={SAVED}
      canEdit
      path="branding/corporate-theme.yml"
      projectId="p1"
      fileNodeId="theme-1"
      {...overrides}
    />,
  );
  const view = EditorView.findFromDOM(container.querySelector<HTMLElement>('.cm-editor')!)!;
  return { view, text: () => view.state.doc.toString() };
}

const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }));

async function waitForAutosave() {
  await act(async () => {
    await jest.advanceTimersByTimeAsync(AUTOSAVE_DEBOUNCE_MS);
  });
}

/** The bodies of every save request, in order. */
const saved = () =>
  mockFetch.mock.calls.filter(([, init]) => init?.method === 'PUT').map(([, init]) => init.body);

describe('ThemeEditor: text that was never saved', () => {
  it('is offered when the theme is opened again, without touching the saved text', async () => {
    localStorage.setItem(DRAFT_KEY, DRAFT);
    const { text } = openTheme();
    expect(screen.getByText(OFFER)).toBeInTheDocument();
    await waitForAutosave();
    expect(text()).toBe(SAVED);
    expect(saved()).toEqual([]);
    expect(localStorage.getItem(DRAFT_KEY)).toBe(DRAFT);
  });

  it('is let go, never offered, when the theme already holds its text', () => {
    localStorage.setItem(DRAFT_KEY, DRAFT);
    openTheme({ content: DRAFT });
    expect(screen.queryByText(OFFER)).not.toBeInTheDocument();
    expect(localStorage.getItem(DRAFT_KEY)).toBeNull();
  });

  it('is saved against the version it was made against once restored, so a theme changed since is never replaced', async () => {
    localStorage.setItem(DRAFT_KEY, DRAFT);
    localStorage.setItem(`${DRAFT_KEY}:base`, 'sha256:before');
    openTheme({ initialTextVersion: 'sha256:changed-since' });
    press('Restore');
    await waitForAutosave();
    const [, init] = mockFetch.mock.calls.find(([, request]) => request?.method === 'PUT') ?? [];
    expect(init?.headers['If-Text-Version']).toBe('sha256:before');
  });

  it('offers nothing when there is none', () => {
    openTheme();
    expect(screen.queryByText(OFFER)).not.toBeInTheDocument();
  });

  it('goes back into the editor and is saved once the author restores it', async () => {
    localStorage.setItem(DRAFT_KEY, DRAFT);
    const { text } = openTheme();
    press('Restore');
    expect(text()).toBe(DRAFT);
    expect(screen.queryByText(OFFER)).not.toBeInTheDocument();
    await waitForAutosave();
    expect(saved()).toEqual([DRAFT]);
    expect(localStorage.getItem(DRAFT_KEY)).toBeNull();
  });

  it.each([
    ['the server refuses the save', () => mockFetch.mockResolvedValue({ ok: false, status: 500, headers: { get: () => null }, json: async () => ({}) })],
    ['the network fails', () => mockFetch.mockRejectedValue(new TypeError('Failed to fetch'))],
  ])('stays kept as a draft when %s', async (_case, fail) => {
    fail();
    localStorage.setItem(DRAFT_KEY, DRAFT);
    const { text } = openTheme();
    press('Restore');
    await waitForAutosave();
    expect(text()).toBe(DRAFT);
    expect(localStorage.getItem(DRAFT_KEY)).toBe(DRAFT);
    expect(screen.getByRole('button', { name: /retry save/i })).toBeInTheDocument();
  });

  it('is deleted when the author discards it', async () => {
    localStorage.setItem(DRAFT_KEY, DRAFT);
    const { text } = openTheme();
    press('Discard');
    await waitForAutosave();
    expect(text()).toBe(SAVED);
    expect(screen.queryByText(OFFER)).not.toBeInTheDocument();
    expect(localStorage.getItem(DRAFT_KEY)).toBeNull();
    expect(saved()).toEqual([]);
  });

  it('discarding the offer keeps newer text that could not be saved either', async () => {
    mockFetch.mockRejectedValue(new TypeError('Failed to fetch'));
    localStorage.setItem(DRAFT_KEY, DRAFT);
    const { view, text } = openTheme();
    act(() => view.dispatch({ changes: { from: view.state.doc.length, insert: '5' } }));
    await waitForAutosave();
    press('Discard');
    expect(localStorage.getItem(DRAFT_KEY)).toBe(text());
  });

  it('never overwrites the saved theme by itself when the connection returns', async () => {
    localStorage.setItem(DRAFT_KEY, DRAFT);
    const { text } = openTheme();
    await act(async () => {
      globalThis.dispatchEvent(new Event('online'));
      await jest.advanceTimersByTimeAsync(0);
    });
    expect(saved()).toEqual([]);
    expect(text()).toBe(SAVED);
    expect(screen.getByText(OFFER)).toBeInTheDocument();
  });

  it('is not offered to a member who may not change the theme, and is kept', () => {
    localStorage.setItem(DRAFT_KEY, DRAFT);
    openTheme({ canEdit: false });
    expect(screen.queryByText(OFFER)).not.toBeInTheDocument();
    expect(localStorage.getItem(DRAFT_KEY)).toBe(DRAFT);
  });

  it('is not offered where the collaboration server keeps the text', () => {
    localStorage.setItem(DRAFT_KEY, DRAFT);
    openTheme({ connectionState: 'connecting' });
    expect(screen.queryByText(OFFER)).not.toBeInTheDocument();
  });
});
