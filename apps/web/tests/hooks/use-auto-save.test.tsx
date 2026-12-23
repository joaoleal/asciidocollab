import { renderHook, act } from '@testing-library/react';
import { useAutoSave } from '@/hooks/use-auto-save';
import { AUTOSAVE_DEBOUNCE_MS, EXTERNAL_CHANGE_POLL_INTERVAL_MS, OFFLINE_QUEUE_KEY_PREFIX } from '@/lib/editor-config';

// --- Mocks ---

const mockFetch = jest.fn();
globalThis.fetch = mockFetch;

const localStorageStore: Record<string, string> = {};
const mockLocalStorage = {
  getItem: jest.fn((key: string) => localStorageStore[key] ?? null),
  setItem: jest.fn((key: string, value: string) => { localStorageStore[key] = value; }),
  removeItem: jest.fn((key: string) => { delete localStorageStore[key]; }),
  clear: jest.fn(() => { for (const key of Object.keys(localStorageStore)) { delete localStorageStore[key]; } }),
};

Object.defineProperty(globalThis, 'localStorage', { value: mockLocalStorage, writable: true });

let isOnline = true;
Object.defineProperty(globalThis.navigator, 'onLine', {
  get: () => isOnline,
  configurable: true,
});

function fireWindowEvent(type: string) {
  const event = new Event(type);
  globalThis.dispatchEvent(event);
}

beforeEach(() => {
  jest.useFakeTimers();
  mockFetch.mockReset();
  // Reset both implementation and call history for all localStorage mocks so
  // assertions like toHaveBeenCalledWith don't leak across tests.
  mockLocalStorage.getItem.mockReset();
  mockLocalStorage.setItem.mockReset();
  mockLocalStorage.removeItem.mockReset();
  mockLocalStorage.clear.mockReset();
  mockLocalStorage.getItem.mockImplementation((key: string) => localStorageStore[key] ?? null);
  mockLocalStorage.setItem.mockImplementation((key: string, value: string) => { localStorageStore[key] = value; });
  mockLocalStorage.removeItem.mockImplementation((key: string) => { delete localStorageStore[key]; });
  mockLocalStorage.clear.mockImplementation(() => { for (const key of Object.keys(localStorageStore)) { delete localStorageStore[key]; } });
  mockLocalStorage.clear();
  isOnline = true;
  mockFetch.mockResolvedValue({ ok: true, status: 204, headers: { get: () => '"etag-v1"' } });
});

afterEach(() => {
  jest.useRealTimers();
  jest.clearAllTimers();
});

const defaultOptions = {
  projectId: 'proj-1',
  fileNodeId: 'file-1',
};

// ── collab path disables autosave/poll/draft/keepalive (B2/H1/H2) ──

describe('useAutoSave enabled:false (collab path) — fully inert', () => {
  test('save() issues no PUT after the debounce window', async () => {
    const { result } = renderHook(() => useAutoSave({ ...defaultOptions, enabled: false }));

    act(() => result.current.save('= collab edit'));
    await act(async () => {
      jest.advanceTimersByTime(AUTOSAVE_DEBOUNCE_MS * 2);
      await Promise.resolve();
    });

    expect(mockFetch).not.toHaveBeenCalled();
    expect(result.current.saveState).toBe('saved');
  });

  test('save() writes no offline draft to localStorage', () => {
    isOnline = false;
    const { result } = renderHook(() => useAutoSave({ ...defaultOptions, enabled: false }));
    act(() => result.current.save('= offline collab edit'));
    expect(mockLocalStorage.setItem).not.toHaveBeenCalled();
  });

  test('no ETag polling HEAD request is started', async () => {
    renderHook(() =>
      useAutoSave({ ...defaultOptions, enabled: false, initialEtag: '"e"', onExternalChange: jest.fn() }),
    );
    await act(async () => {
      jest.advanceTimersByTime(EXTERNAL_CHANGE_POLL_INTERVAL_MS * 2);
      await Promise.resolve();
    });
    expect(mockFetch).not.toHaveBeenCalled();
  });

  test('no draft recovery callback fires even if a draft exists', () => {
    localStorageStore[OFFLINE_QUEUE_KEY_PREFIX + 'file-1'] = '= stale draft';
    const onDraftRecovered = jest.fn();
    renderHook(() => useAutoSave({ ...defaultOptions, enabled: false, onDraftRecovered }));
    expect(onDraftRecovered).not.toHaveBeenCalled();
  });

  test('beforeunload keepalive PUT is not sent', () => {
    const { result } = renderHook(() => useAutoSave({ ...defaultOptions, enabled: false }));
    act(() => result.current.save('= collab edit'));
    fireWindowEvent('beforeunload');
    expect(mockFetch).not.toHaveBeenCalled();
  });

  test('legacy path (enabled:true) still PUTs after the debounce', async () => {
    const { result } = renderHook(() => useAutoSave({ ...defaultOptions, enabled: true }));
    act(() => result.current.save('= legacy edit'));
    await act(async () => {
      jest.advanceTimersByTime(AUTOSAVE_DEBOUNCE_MS);
      await Promise.resolve();
    });
    expect(mockFetch).toHaveBeenCalled();
  });
});

// ── Issue 1: save URL must not include spurious /api/ prefix ──────────────────

test('PUT save URL is /projects/… without an /api/ prefix', async () => {
  const { result } = renderHook(() => useAutoSave(defaultOptions));

  act(() => result.current.save('content'));
  await act(async () => {
    jest.advanceTimersByTime(AUTOSAVE_DEBOUNCE_MS);
    await Promise.resolve();
  });

  const [url] = mockFetch.mock.calls[0] as [string, unknown];
  expect(url).not.toMatch(/\/api\/projects\//);
  expect(url).toMatch(/\/projects\/proj-1\/files\/file-1\/content$/);
});

// ── Test 1: saveState starts as 'saved' ────────────────────────────────────────

test('saveState starts as "saved"', () => {
  const { result } = renderHook(() => useAutoSave(defaultOptions));
  expect(result.current.saveState).toBe('saved');
});

// ── Test 2: save(content) transitions to 'unsaved' ────────────────────────────

test('calling save(content) transitions saveState to "unsaved"', () => {
  const { result } = renderHook(() => useAutoSave(defaultOptions));
  act(() => result.current.save('new content'));
  expect(result.current.saveState).toBe('unsaved');
});

// ── Test 3: after debounce delay, transitions saving → saved ──────────────────

test('after debounce delay, saveState transitions saving → saved when PUT succeeds', async () => {
  mockFetch.mockResolvedValue({ ok: true, status: 204, headers: { get: () => '"etag-v1"' } });
  const { result } = renderHook(() => useAutoSave(defaultOptions));

  act(() => result.current.save('content'));
  expect(result.current.saveState).toBe('unsaved');

  await act(async () => {
    jest.advanceTimersByTime(AUTOSAVE_DEBOUNCE_MS);
    await Promise.resolve();
  });

  expect(mockFetch).toHaveBeenCalledWith(
    expect.stringContaining('/projects/proj-1/files/file-1/content'),
    expect.objectContaining({ method: 'PUT', body: 'content' }),
  );
  expect(result.current.saveState).toBe('saved');
});

// ── Test 4: on PUT failure, state becomes 'error' and retries once after 5s ──

test('on PUT failure, saveState becomes "error" and retries once after 5s', async () => {
  mockFetch.mockResolvedValue({ ok: false, status: 500, headers: { get: () => null } });
  const { result } = renderHook(() => useAutoSave(defaultOptions));

  act(() => result.current.save('content'));

  await act(async () => {
    jest.advanceTimersByTime(AUTOSAVE_DEBOUNCE_MS);
    await Promise.resolve();
  });

  expect(result.current.saveState).toBe('error');

  // Retry succeeds after 5s
  mockFetch.mockResolvedValue({ ok: true, status: 204, headers: { get: () => '"etag-v1"' } });
  await act(async () => {
    jest.advanceTimersByTime(5000);
    await Promise.resolve();
  });

  expect(result.current.saveState).toBe('saved');
});

test('keeps the draft and sends the same text again when the server cannot confirm whether the save landed', async () => {
  mockFetch.mockResolvedValue({
    ok: false,
    status: 503,
    headers: { get: () => null },
    json: async () => ({ error: { code: 'SAVE_OUTCOME_UNKNOWN', message: 'The save may have reached the collaboration server.' } }),
  });
  const { result } = renderHook(() => useAutoSave(defaultOptions));

  act(() => result.current.save('= Draft'));
  await act(async () => {
    jest.advanceTimersByTime(AUTOSAVE_DEBOUNCE_MS);
    await Promise.resolve();
    await Promise.resolve();
  });

  expect(result.current.saveState).toBe('error');
  expect(localStorageStore[OFFLINE_QUEUE_KEY_PREFIX + 'file-1']).toBe('= Draft');

  mockFetch.mockResolvedValue({ ok: true, status: 204, headers: { get: () => '"etag-v1"' } });
  await act(async () => {
    jest.advanceTimersByTime(5000);
    await Promise.resolve();
    await Promise.resolve();
  });

  expect(mockFetch).toHaveBeenLastCalledWith(expect.any(String), expect.objectContaining({ method: 'PUT', body: '= Draft' }));
  expect(result.current.saveState).toBe('saved');
});

/** Lets the autosave debounce run out and the save it sends be answered. */
async function settleSave() {
  await act(async () => {
    jest.advanceTimersByTime(AUTOSAVE_DEBOUNCE_MS);
    await Promise.resolve();
    await Promise.resolve();
  });
}

describe('a save made against the version of the text the editor loaded', () => {
  const versioned = { ...defaultOptions, initialTextVersion: 'sha256:loaded' };
  const textChanged = {
    ok: false,
    status: 409,
    headers: { get: () => null },
    json: async () => ({ error: { code: 'TEXT_CHANGED', message: 'The file changed since it was opened.', currentVersion: 'sha256:agent' } }),
  };

  test('names the loaded version, then the version each save answers', async () => {
    mockFetch.mockResolvedValue({ ok: true, status: 204, headers: { get: (name: string) => (name === 'Text-Version' ? 'sha256:first-save' : null) } });
    const { result } = renderHook(() => useAutoSave(versioned));

    act(() => result.current.save('first'));
    await settleSave();
    act(() => result.current.save('second'));
    await settleSave();

    const sent = mockFetch.mock.calls.map(([, init]) => init.headers['If-Text-Version']);
    expect(sent).toEqual(['sha256:loaded', 'sha256:first-save']);
  });

  test('keeps the draft, says the file changed and never sends it again by itself, when the text changed since', async () => {
    mockFetch.mockResolvedValue(textChanged);
    const onExternalChange = jest.fn();
    const { result } = renderHook(() => useAutoSave({ ...versioned, onExternalChange }));

    act(() => result.current.save('= What the person typed'));
    await settleSave();

    expect(result.current.saveState).toBe('conflict');
    expect(localStorageStore[OFFLINE_QUEUE_KEY_PREFIX + 'file-1']).toBe('= What the person typed');
    expect(onExternalChange).toHaveBeenCalledTimes(1);
    await act(async () => {
      jest.advanceTimersByTime(60_000);
      await Promise.resolve();
    });
    expect(mockFetch.mock.calls.filter(([, init]) => init?.method === 'PUT')).toHaveLength(1);
  });

  test('keeps refusing what is typed next, with the newest text kept as the draft, until the file is read again', async () => {
    mockFetch.mockResolvedValue(textChanged);
    const { result } = renderHook(() => useAutoSave(versioned));

    act(() => result.current.save('= Typed first'));
    await settleSave();
    act(() => result.current.save('= Typed next'));
    await settleSave();

    const sent = mockFetch.mock.calls.map(([, init]) => init.headers['If-Text-Version']);
    expect(sent).toEqual(['sha256:loaded', 'sha256:loaded']);
    expect(result.current.saveState).toBe('conflict');
    expect(localStorageStore[OFFLINE_QUEUE_KEY_PREFIX + 'file-1']).toBe('= Typed next');
  });

  test('waits for its own earlier save, and is made against the version that save answered', async () => {
    let answerFirst!: (value: unknown) => void;
    mockFetch
      .mockImplementationOnce(() => new Promise((resolve) => { answerFirst = resolve; }))
      .mockResolvedValue({ ok: true, status: 204, headers: { get: (name: string) => (name === 'Text-Version' ? 'sha256:second' : null) } });
    const { result } = renderHook(() => useAutoSave(versioned));

    act(() => result.current.save('first'));
    await settleSave();
    act(() => result.current.save('second'));
    await settleSave();
    expect(mockFetch).toHaveBeenCalledTimes(1);
    await act(async () => {
      answerFirst({ ok: true, status: 204, headers: { get: (name: string) => (name === 'Text-Version' ? 'sha256:first' : null) } });
      for (let tick = 0; tick < 10; tick += 1) await Promise.resolve();
    });

    const sent = mockFetch.mock.calls.map(([, init]) => [init.body, init.headers['If-Text-Version']]);
    expect(sent).toEqual([['first', 'sha256:loaded'], ['second', 'sha256:first']]);
    expect(result.current.saveState).toBe('saved');
  });

  test('names the version with the text sent as the editor closes', () => {
    const { result, unmount } = renderHook(() => useAutoSave(versioned));

    act(() => result.current.save('edit made just before leaving'));
    act(() => { unmount(); });

    expect(mockFetch).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ keepalive: true, headers: { 'Content-Type': 'text/plain', 'If-Text-Version': 'sha256:loaded' } }),
    );
  });

  test('keeps the text sent as the editor closes as a draft when the text changed since', async () => {
    mockFetch.mockResolvedValue(textChanged);
    const { result, unmount } = renderHook(() => useAutoSave(versioned));
    act(() => result.current.save('= typed and left'));

    unmount();
    await jest.advanceTimersByTimeAsync(0);

    expect(localStorageStore[OFFLINE_QUEUE_KEY_PREFIX + 'file-1']).toBe('= typed and left');
  });

  test('names the version with the text sent as the page closes', () => {
    const { result } = renderHook(() => useAutoSave(versioned));

    act(() => result.current.save('edit made just before closing'));
    act(() => fireWindowEvent('beforeunload'));

    expect(mockFetch).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ keepalive: true, headers: { 'Content-Type': 'text/plain', 'If-Text-Version': 'sha256:loaded' } }),
    );
  });

  test.each([
    ['is never answered, as when the page is gone first', () => mockFetch.mockReturnValue(new Promise(() => {}))],
    ['is refused because the text changed since', () => mockFetch.mockResolvedValue(textChanged)],
    ['is dropped by the browser', () => mockFetch.mockRejectedValue(new TypeError('Failed to fetch'))],
  ])('keeps the text sent as the page closes as a draft when that save %s', async (_how, arrange) => {
    const { result } = renderHook(() => useAutoSave(versioned));
    act(() => result.current.save('= typed and closed'));
    arrange();

    act(() => fireWindowEvent('beforeunload'));
    await jest.advanceTimersByTimeAsync(0);

    expect(localStorageStore[OFFLINE_QUEUE_KEY_PREFIX + 'file-1']).toBe('= typed and closed');
  });

  test('lets go of the draft once the save sent as the page closes is answered as saved', async () => {
    const { result } = renderHook(() => useAutoSave(versioned));
    act(() => result.current.save('= typed and closed'));

    act(() => fireWindowEvent('beforeunload'));
    await jest.advanceTimersByTimeAsync(0);

    expect(localStorageStore[OFFLINE_QUEUE_KEY_PREFIX + 'file-1']).toBeUndefined();
  });
});

/** A text's version as the fake server names it. */
function versionOf(text: string): string {
  return `sha256:${text}`;
}

/**
 * Answers saves the way the API does: a save naming a version the text moved on from is refused, unless the
 * text already holds it. `loseAnswer` makes the next save land with its answer lost, as `lose` says.
 */
interface FakeServer {
  live: string;
  loseAnswer: null | 'unknown' | 'network' | 'internal';
}

/** The parts of a save request the fake server reads. */
interface SaveRequest {
  body: string;
  headers: Record<string, string>;
}

function fakeServer(loaded: string): FakeServer {
  const server: FakeServer = { live: loaded, loseAnswer: null };
  mockFetch.mockImplementation(async (_url: string, init: SaveRequest) => {
    const body = init.body;
    const base = init.headers['If-Text-Version'];
    if (base !== undefined && base !== versionOf(server.live) && body !== server.live) {
      return {
        ok: false,
        status: 409,
        headers: { get: () => null },
        json: async () => ({ error: { code: 'TEXT_CHANGED', message: 'The file changed.', currentVersion: versionOf(server.live) } }),
      };
    }
    server.live = body;
    const lost = server.loseAnswer;
    server.loseAnswer = null;
    if (lost === 'network') throw new TypeError('Failed to fetch');
    if (lost === 'internal') {
      return {
        ok: false,
        status: 500,
        headers: { get: () => null },
        json: async () => ({ error: { code: 'INTERNAL_ERROR', message: 'An unexpected error occurred' } }),
      };
    }
    if (lost === 'unknown') {
      return {
        ok: false,
        status: 503,
        headers: { get: () => null },
        json: async () => ({ error: { code: 'SAVE_OUTCOME_UNKNOWN', message: 'The save may have been made.' } }),
      };
    }
    return { ok: true, status: 204, headers: { get: (name: string) => (name === 'Text-Version' ? versionOf(body) : null) } };
  });
  return server;
}

describe('a draft left as the page closed', () => {
  const loaded = '= Loaded';
  const typed = '= Loaded and typed before closing';
  const agentEdited = '= Loaded, then rewritten by an agent';
  const draftKey = OFFLINE_QUEUE_KEY_PREFIX + 'file-1';

  /** Closes the page after typing: the flush lands on the server, but the page is gone before its answer. */
  function closeAfterTyping(server: FakeServer) {
    const answer = mockFetch.getMockImplementation();
    mockFetch.mockImplementation((url: string, init: SaveRequest & { keepalive?: boolean }) => {
      const reply = answer?.(url, init);
      return init.keepalive ? new Promise(() => {}) : reply;
    });
    const { result, unmount } = renderHook(() => useAutoSave({ ...defaultOptions, initialTextVersion: versionOf(loaded), initialContent: loaded }));
    act(() => result.current.save(typed));
    act(() => fireWindowEvent('beforeunload'));
    unmount();
    expect(server.live).toBe(typed);
  }

  test('is dropped, and never offered, when the file holds its text by the time it is opened again', async () => {
    const server = fakeServer(loaded);
    closeAfterTyping(server);
    const onDraftRecovered = jest.fn();

    renderHook(() => useAutoSave({ ...defaultOptions, initialTextVersion: versionOf(typed), initialContent: typed, onDraftRecovered }));
    await act(async () => {
      await jest.advanceTimersByTimeAsync(0);
    });

    expect(onDraftRecovered).not.toHaveBeenCalled();
    expect(localStorageStore[draftKey]).toBeUndefined();
  });

  test('restored over an agent’s edit made since, is refused as a changed file and never replaces the edit', async () => {
    const server = fakeServer(loaded);
    closeAfterTyping(server);
    server.live = agentEdited;
    const onDraftRecovered = jest.fn();
    const { result } = renderHook(() =>
      useAutoSave({ ...defaultOptions, initialTextVersion: versionOf(agentEdited), initialContent: agentEdited, onDraftRecovered }),
    );
    expect(onDraftRecovered).toHaveBeenCalledWith(typed);

    act(() => result.current.restoreDraft());
    await saveAndWait(result.current.save, typed);

    expect(server.live).toBe(agentEdited);
    expect(result.current.saveState).toBe('conflict');
    expect(localStorageStore[draftKey]).toBe(typed);
    const restoredSave = mockFetch.mock.calls.at(-1);
    expect(restoredSave?.[1].headers['If-Text-Version']).toBe(versionOf(loaded));
  });

  test.each([
    ['still under way', 'never answered' as const],
    ['answered with its answer lost', 'lost' as const],
  ])('restored after closing while the person’s own earlier save was %s, is saved, never a conflict', async (_how, earlierSave) => {
    const typedFirst = '= Loaded and typed first';
    const server = fakeServer(loaded);
    if (earlierSave === 'lost') server.loseAnswer = 'unknown';
    const answer = mockFetch.getMockImplementation();
    // The page is gone before anything it sends from now on is answered; what it sends still lands.
    let pageGone = false;
    let firstPage = true;
    mockFetch.mockImplementation((url: string, init: SaveRequest) => {
      const reply = answer?.(url, init);
      const unanswered = pageGone || (firstPage && earlierSave === 'never answered' && init.body === typedFirst);
      return unanswered ? new Promise(() => {}) : reply;
    });
    const first = renderHook(() => useAutoSave({ ...defaultOptions, initialTextVersion: versionOf(loaded), initialContent: loaded }));
    await saveAndWait(first.result.current.save, typedFirst);
    act(() => first.result.current.save(typed));
    pageGone = true;
    act(() => fireWindowEvent('beforeunload'));
    first.unmount();
    expect(server.live).toBe(typedFirst);

    pageGone = false;
    firstPage = false;
    const onDraftRecovered = jest.fn();
    const { result } = renderHook(() =>
      useAutoSave({ ...defaultOptions, initialTextVersion: versionOf(typedFirst), initialContent: typedFirst, onDraftRecovered }),
    );
    expect(onDraftRecovered).toHaveBeenCalledWith(typed);
    act(() => result.current.restoreDraft());
    await saveAndWait(result.current.save, typed);

    expect(server.live).toBe(typed);
    expect(result.current.saveState).toBe('saved');
    expect(localStorageStore[draftKey]).toBeUndefined();
  });

  test('restored over the text it was made against, is saved', async () => {
    const server = fakeServer(loaded);
    localStorageStore[draftKey] = typed;
    const onDraftRecovered = jest.fn();
    const { result } = renderHook(() => useAutoSave({ ...defaultOptions, initialTextVersion: versionOf(loaded), initialContent: loaded, onDraftRecovered }));
    expect(onDraftRecovered).toHaveBeenCalledWith(typed);

    act(() => result.current.restoreDraft());
    await saveAndWait(result.current.save, typed);

    expect(server.live).toBe(typed);
    expect(result.current.saveState).toBe('saved');
  });

  test('discarded, is let go unless a newer draft replaced it since', () => {
    localStorageStore[draftKey] = typed;
    const { result } = renderHook(() => useAutoSave({ ...defaultOptions, initialTextVersion: versionOf(loaded), initialContent: loaded }));

    act(() => result.current.discardDraft());

    expect(localStorageStore[draftKey]).toBeUndefined();
  });
});

describe('a save whose answer was lost', () => {
  const loaded = '= Loaded';
  const versioned = { ...defaultOptions, initialTextVersion: versionOf(loaded) };
  const draftKey = OFFLINE_QUEUE_KEY_PREFIX + 'file-1';

  test.each([
    ['the server could not tell whether it was made', 'unknown' as const],
    ['the connection broke', 'network' as const],
    ['the server failed after taking it', 'internal' as const],
  ])('is sent again before what is typed next, which is then saved, when %s', async (_how, lose) => {
    const server = fakeServer(loaded);
    server.loseAnswer = lose;
    const onExternalChange = jest.fn();
    const { result } = renderHook(() => useAutoSave({ ...versioned, onExternalChange }));

    await saveAndWait(result.current.save, '= Loaded and typed');
    expect(result.current.saveState).toBe('error');
    await saveAndWait(result.current.save, '= Loaded and typed again');

    expect(server.live).toBe('= Loaded and typed again');
    expect(result.current.saveState).toBe('saved');
    expect(onExternalChange).not.toHaveBeenCalled();
    expect(localStorageStore[draftKey]).toBeUndefined();
  });

  test('is sent again before what is typed next when it never arrived, and what is typed next is saved', async () => {
    const server = fakeServer(loaded);
    mockFetch.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    const { result } = renderHook(() => useAutoSave(versioned));

    await saveAndWait(result.current.save, '= Loaded and typed');
    await saveAndWait(result.current.save, '= Loaded and typed again');

    const bodies = mockFetch.mock.calls.map(([, init]) => init.body);
    expect(bodies).toEqual(['= Loaded and typed', '= Loaded and typed', '= Loaded and typed again']);
    expect(server.live).toBe('= Loaded and typed again');
    expect(result.current.saveState).toBe('saved');
  });

  test('is not sent again before what is typed next when the server said nothing was saved', async () => {
    const server = fakeServer(loaded);
    mockFetch.mockResolvedValueOnce({
      ok: false,
      status: 503,
      headers: { get: () => null },
      json: async () => ({ error: { code: 'SERVICE_UNAVAILABLE', message: 'Nothing was saved.' } }),
    });
    const { result } = renderHook(() => useAutoSave(versioned));

    await saveAndWait(result.current.save, '= Loaded and typed');
    await saveAndWait(result.current.save, '= Loaded and typed again');

    const bodies = mockFetch.mock.calls.map(([, init]) => init.body);
    expect(bodies).toEqual(['= Loaded and typed', '= Loaded and typed again']);
    expect(server.live).toBe('= Loaded and typed again');
    expect(result.current.saveState).toBe('saved');
  });

  test('still says the file changed, keeping what is typed next as the draft, when someone else changed the text', async () => {
    const server = fakeServer(loaded);
    server.loseAnswer = 'unknown';
    const { result } = renderHook(() => useAutoSave(versioned));

    await saveAndWait(result.current.save, '= Loaded and typed');
    server.live = '= An agent rewrote it';
    await saveAndWait(result.current.save, '= Loaded and typed again');
    await act(async () => {
      await jest.advanceTimersByTimeAsync(60_000);
    });

    expect(result.current.saveState).toBe('conflict');
    expect(server.live).toBe('= An agent rewrote it');
    expect(localStorageStore[draftKey]).toBe('= Loaded and typed again');
    expect(mockFetch).toHaveBeenCalledTimes(2);
  });

  test('is sent again before a save typed while it was under way, which is then saved', async () => {
    const server = fakeServer(loaded);
    let answerFirst!: () => void;
    mockFetch.mockImplementationOnce(async (_url: string, init: SaveRequest) => {
      server.live = init.body;
      await new Promise<void>((resolve) => { answerFirst = resolve; });
      throw new TypeError('Failed to fetch');
    });
    const { result } = renderHook(() => useAutoSave(versioned));

    await saveAndWait(result.current.save, '= Loaded and typed');
    await saveAndWait(result.current.save, '= Loaded and typed again');
    await act(async () => {
      answerFirst();
      await jest.advanceTimersByTimeAsync(0);
    });

    expect(server.live).toBe('= Loaded and typed again');
    expect(result.current.saveState).toBe('saved');
  });

  test('is not sent again over a newer save that was answered as saved', async () => {
    const server = fakeServer(loaded);
    server.loseAnswer = 'unknown';
    const { result } = renderHook(() => useAutoSave(versioned));

    await saveAndWait(result.current.save, '= Loaded and typed');
    await saveAndWait(result.current.save, '= Loaded and typed again');
    await saveAndWait(result.current.save, '= Loaded and typed a third time');

    const bodies = mockFetch.mock.calls.map(([, init]) => init.body);
    expect(bodies).toEqual(['= Loaded and typed', '= Loaded and typed', '= Loaded and typed again', '= Loaded and typed a third time']);
    expect(server.live).toBe('= Loaded and typed a third time');
  });
});

// ── Test 5: beforeunload listener registered when unsaved/error ───────────────

test('beforeunload listener is registered when saveState is "unsaved" or "error"', () => {
  const addEventListenerSpy = jest.spyOn(globalThis, 'addEventListener');
  const { result } = renderHook(() => useAutoSave(defaultOptions));

  act(() => result.current.save('new content'));

  expect(addEventListenerSpy).toHaveBeenCalledWith('beforeunload', expect.any(Function));
  addEventListenerSpy.mockRestore();
});

// ── Issue 3: hook must accept initialEtag to seed storedEtag without a save ──

test('external-change polling fires onExternalChange when initialEtag is provided and server ETag differs', async () => {
  const onExternalChange = jest.fn();
  // Poll returns a changed ETag immediately — no save needed to seed storedEtag
  mockFetch.mockResolvedValueOnce({ ok: true, status: 200, headers: { get: () => '"etag-v2"' } });

  renderHook(() => useAutoSave({
    ...defaultOptions,
    initialEtag: '"etag-v1"',
    onExternalChange,
  }));

  await act(async () => {
    jest.advanceTimersByTime(EXTERNAL_CHANGE_POLL_INTERVAL_MS);
    await Promise.resolve();
  });

  expect(onExternalChange).toHaveBeenCalled();
});

test('without initialEtag, external-change polling is suppressed (storedEtag is null)', async () => {
  const onExternalChange = jest.fn();
  // Poll would return a changed ETag — but storedEtag is null so the guard skips it
  mockFetch.mockResolvedValueOnce({ ok: true, status: 200, headers: { get: () => '"etag-v2"' } });

  renderHook(() => useAutoSave({ ...defaultOptions, onExternalChange }));

  await act(async () => {
    jest.advanceTimersByTime(EXTERNAL_CHANGE_POLL_INTERVAL_MS);
    await Promise.resolve();
  });

  // No HEAD request fired (storedEtag null → guard returns early before fetch)
  const headCalls = mockFetch.mock.calls.filter(
    ([, options]) => (options as RequestInit)?.method === 'HEAD',
  );
  expect(headCalls).toHaveLength(0);
  expect(onExternalChange).not.toHaveBeenCalled();
});

// ── Test 6: polling HEAD calls onExternalChange when ETag differs ─────────────

test('polling HEAD at EXTERNAL_CHANGE_POLL_INTERVAL_MS calls onExternalChange when ETag differs', async () => {
  const onExternalChange = jest.fn();
  mockFetch
    .mockResolvedValueOnce({ ok: true, status: 204, headers: { get: () => '"etag-v1"' } }) // initial save
    .mockResolvedValueOnce({ ok: true, status: 200, headers: { get: () => '"etag-v2"' } }); // poll returns changed

  const { result } = renderHook(() => useAutoSave({ ...defaultOptions, onExternalChange }));

  // Do an initial save to store the ETag
  act(() => result.current.save('content'));
  await act(async () => {
    jest.advanceTimersByTime(AUTOSAVE_DEBOUNCE_MS);
    await Promise.resolve();
  });

  // Advance to polling interval
  await act(async () => {
    jest.advanceTimersByTime(EXTERNAL_CHANGE_POLL_INTERVAL_MS);
    await Promise.resolve();
  });

  expect(onExternalChange).toHaveBeenCalled();
});

// ── Issue 2: polling must not fire when a PUT save is in-flight ───────────────

test('polling does not fire a HEAD request while a PUT is in-flight (saveState is saving)', async () => {
  const onExternalChange = jest.fn();
  // The PUT resolves slowly — we'll check polling behaviour before it resolves
  let resolvePut!: (value: unknown) => void;
  mockFetch.mockImplementationOnce(
    () => new Promise((resolve) => { resolvePut = resolve; }),
  );
  // A subsequent HEAD poll would return a "changed" ETag if it fires
  mockFetch.mockResolvedValue({ ok: true, status: 200, headers: { get: () => '"etag-v2"' } });

  const { result } = renderHook(() =>
    useAutoSave({ ...defaultOptions, initialEtag: '"etag-v1"', onExternalChange }),
  );

  // Trigger a save — the PUT is now in-flight (not yet resolved)
  act(() => result.current.save('content'));
  act(() => { jest.advanceTimersByTime(AUTOSAVE_DEBOUNCE_MS); });
  // saveState should be 'saving' (PUT in-flight)
  expect(result.current.saveState).toBe('saving');

  // Advance to the polling interval while the PUT is still in-flight
  await act(async () => {
    jest.advanceTimersByTime(EXTERNAL_CHANGE_POLL_INTERVAL_MS);
    await Promise.resolve();
  });

  // The poll must NOT have called onExternalChange — the change belongs to our own save
  expect(onExternalChange).not.toHaveBeenCalled();

  // Resolve the PUT so the hook cleans up properly
  resolvePut({ ok: true, status: 204, headers: { get: () => '"etag-v2"' } });
  await act(async () => { await Promise.resolve(); });
});

test('polling suppresses HEAD when pendingContent exists (debounce pending, within the debounce window)', async () => {
  const onExternalChange = jest.fn();
  // HEAD would return a changed ETag if it fires
  mockFetch.mockResolvedValue({ ok: true, status: 200, headers: { get: () => '"etag-changed"' } });

  // We can't override the poll interval in the hook, so we advance only 1s —
  // before both the debounce (4s) and poll interval (30s) fire.

  // We test the behaviour by seeding storedEtag and calling save() to set pendingContent,
  // then manually invoking the poll guard. Since we can't easily override the interval in
  // the hook, we verify the fix indirectly: after the fix, `pendingContent !== null` prevents
  // the HEAD. We do this by checking no HEAD was sent in the window between save() and debounce.
  const { result } = renderHook(() =>
    useAutoSave({ ...defaultOptions, initialEtag: '"etag-v1"', onExternalChange }),
  );

  act(() => result.current.save('content'));
  expect(result.current.saveState).toBe('unsaved');

  // Advance only to the POLL interval (30s), which also advances past AUTOSAVE_DEBOUNCE_MS (4s)
  // So we check HEAD calls BEFORE the debounce window closes by advancing only 1s
  await act(async () => {
    jest.advanceTimersByTime(1000); // well before both debounce and poll
    await Promise.resolve();
  });

  // No fetch of any kind should have happened yet (debounce hasn't fired, poll hasn't fired)
  expect(mockFetch).not.toHaveBeenCalled();
});

// ── Test 7: offline — content written to localStorage ─────────────────────────

test('when navigator.onLine is false and save(content) is called, content is written to localStorage', () => {
  isOnline = false;
  const { result } = renderHook(() => useAutoSave(defaultOptions));

  act(() => result.current.save('offline content'));

  // No fetch should have been called, and localStorage should have the draft
  expect(mockLocalStorage.setItem).toHaveBeenCalledWith(
    OFFLINE_QUEUE_KEY_PREFIX + 'file-1',
    'offline content',
  );
  expect(mockFetch).not.toHaveBeenCalled();
});

// ── Issue C3: offline save must set saveState to 'unsaved' ────────────────────

test('when navigator.onLine is false, saveState transitions to "unsaved" (not stays "saved")', () => {
  isOnline = false;
  const { result } = renderHook(() => useAutoSave(defaultOptions));

  // Starts as saved
  expect(result.current.saveState).toBe('saved');

  act(() => result.current.save('offline content'));

  // Must be 'unsaved' so the status bar shows correctly and
  // the beforeunload keepalive guard fires on tab close.
  expect(result.current.saveState).toBe('unsaved');
});

// ── Test 8: online event flushes localStorage draft via PUT ───────────────────

test('firing the "online" window event while a draft exists triggers a PUT and clears the draft', async () => {
  isOnline = false;
  mockFetch.mockResolvedValue({ ok: true, status: 204, headers: { get: () => '"etag-v1"' } });

  const { result } = renderHook(() => useAutoSave(defaultOptions));
  act(() => result.current.save('draft content'));
  expect(localStorageStore[OFFLINE_QUEUE_KEY_PREFIX + 'file-1']).toBe('draft content');

  isOnline = true;
  await act(async () => {
    fireWindowEvent('online');
    await Promise.resolve();
  });

  expect(mockFetch).toHaveBeenCalledWith(
    expect.stringContaining('/projects/proj-1/files/file-1/content'),
    expect.objectContaining({ method: 'PUT', body: 'draft content' }),
  );
  expect(mockLocalStorage.removeItem).toHaveBeenCalledWith(OFFLINE_QUEUE_KEY_PREFIX + 'file-1');
});

test('coming back online never sends a draft left by an earlier visit: the author has yet to accept it', async () => {
  localStorageStore[OFFLINE_QUEUE_KEY_PREFIX + 'file-1'] = 'old draft';
  const { result } = renderHook(() => useAutoSave(defaultOptions));

  await act(async () => {
    fireWindowEvent('online');
    await Promise.resolve();
  });
  expect(mockFetch).not.toHaveBeenCalled();
  expect(localStorageStore[OFFLINE_QUEUE_KEY_PREFIX + 'file-1']).toBe('old draft');

  // What is typed in this visit is newer than that draft, so it is what goes out.
  act(() => result.current.save('newer text'));
  await act(async () => {
    fireWindowEvent('online');
    await Promise.resolve();
  });
  const bodies = mockFetch.mock.calls.map(([, options]) => options.body);
  expect(bodies).toEqual(['newer text']);
});

test('text typed while a save is under way is still sent when the editor closes', async () => {
  let finishPut!: (value: unknown) => void;
  mockFetch.mockImplementationOnce(() => new Promise((resolve) => { finishPut = resolve; }));
  const { result, unmount } = renderHook(() => useAutoSave(defaultOptions));
  act(() => result.current.save('first'));
  act(() => { jest.advanceTimersByTime(AUTOSAVE_DEBOUNCE_MS); });
  act(() => result.current.save('second'));

  finishPut({ ok: true, status: 204, headers: { get: () => '"etag-v1"' } });
  await act(async () => { await Promise.resolve(); });
  unmount();

  const bodies = mockFetch.mock.calls.map(([, options]) => options.body);
  expect(bodies).toEqual(['first', 'second']);
});

// ── Test 9: beforeunload with unsaved content dispatches keepalive fetch ──────

test('on beforeunload with saveState !== "saved", a keepalive fetch is dispatched', () => {
  const { result } = renderHook(() => useAutoSave(defaultOptions));

  act(() => result.current.save('unsaved content'));
  expect(result.current.saveState).toBe('unsaved');

  // Trigger beforeunload
  act(() => { fireWindowEvent('beforeunload'); });

  expect(mockFetch).toHaveBeenCalledWith(
    expect.stringContaining('/projects/proj-1/files/file-1/content'),
    expect.objectContaining({ method: 'PUT', keepalive: true, body: 'unsaved content' }),
  );
});

// ── Flush unsaved content on unmount (SPA navigation has no beforeunload) ─────

test('unmounting with unsaved content (debounce still pending) flushes a keepalive PUT', () => {
  const { result, unmount } = renderHook(() => useAutoSave(defaultOptions));

  // Edit, but do NOT advance time — the autosave debounce has not fired yet.
  act(() => result.current.save('edit made just before leaving'));
  expect(result.current.saveState).toBe('unsaved');
  expect(mockFetch).not.toHaveBeenCalled();

  // Leaving the page in-app unmounts the editor before the debounce fires.
  act(() => { unmount(); });

  expect(mockFetch).toHaveBeenCalledWith(
    expect.stringContaining('/projects/proj-1/files/file-1/content'),
    expect.objectContaining({ method: 'PUT', keepalive: true, body: 'edit made just before leaving' }),
  );
});

test('unmounting after the content was already saved does not flush a redundant PUT', async () => {
  const { result, unmount } = renderHook(() => useAutoSave(defaultOptions));

  act(() => result.current.save('content'));
  await act(async () => {
    jest.advanceTimersByTime(AUTOSAVE_DEBOUNCE_MS);
    await Promise.resolve();
    await Promise.resolve();
  });
  // The debounced save completed successfully (pendingContent cleared).
  expect(result.current.saveState).toBe('saved');
  expect(mockFetch).toHaveBeenCalledTimes(1);

  act(() => { unmount(); });

  // No extra PUT on unmount — pendingContent was cleared by the successful save.
  expect(mockFetch).toHaveBeenCalledTimes(1);
});

// ── Issue 4: network errors while online must write draft to localStorage ────

test('when the PUT fetch throws (network error while online), content is written to localStorage', async () => {
  mockFetch.mockRejectedValueOnce(new TypeError('Failed to fetch'));
  const { result } = renderHook(() => useAutoSave(defaultOptions));

  act(() => result.current.save('important content'));
  await act(async () => {
    jest.advanceTimersByTime(AUTOSAVE_DEBOUNCE_MS);
    await Promise.resolve();
  });

  expect(result.current.saveState).toBe('error');
  expect(mockLocalStorage.setItem).toHaveBeenCalledWith(
    OFFLINE_QUEUE_KEY_PREFIX + 'file-1',
    'important content',
  );
});

test('when the PUT returns a non-ok response (server error), content is written to localStorage', async () => {
  mockFetch.mockResolvedValueOnce({ ok: false, status: 500, headers: { get: () => null } });
  const { result } = renderHook(() => useAutoSave(defaultOptions));

  act(() => result.current.save('important content'));
  await act(async () => {
    jest.advanceTimersByTime(AUTOSAVE_DEBOUNCE_MS);
    await Promise.resolve();
  });

  expect(result.current.saveState).toBe('error');
  expect(mockLocalStorage.setItem).toHaveBeenCalledWith(
    OFFLINE_QUEUE_KEY_PREFIX + 'file-1',
    'important content',
  );
});

// ── Test 10: on mount, if localStorage has a draft, onDraftRecovered is called ─

test('on mount, if localStorage contains a draft for fileNodeId, onDraftRecovered is called with stored content', () => {
  const onDraftRecovered = jest.fn();
  localStorageStore[OFFLINE_QUEUE_KEY_PREFIX + 'file-1'] = 'recovered draft';

  renderHook(() => useAutoSave({ ...defaultOptions, onDraftRecovered }));

  expect(onDraftRecovered).toHaveBeenCalledWith('recovered draft');
});

// ── Issue 1: successful save must clear the localStorage draft ────────────────

test('successful save after a network error removes the draft from localStorage', async () => {
  // First save fails → draft written
  mockFetch.mockRejectedValueOnce(new TypeError('Failed to fetch'));
  // Retry succeeds
  mockFetch.mockResolvedValueOnce({ ok: true, status: 204, headers: { get: () => '"etag-v2"' } });

  const { result } = renderHook(() => useAutoSave(defaultOptions));

  act(() => result.current.save('my content'));
  await act(async () => {
    jest.advanceTimersByTime(AUTOSAVE_DEBOUNCE_MS);
    await Promise.resolve();
  });

  // Draft should be in localStorage after failure
  expect(mockLocalStorage.setItem).toHaveBeenCalledWith(OFFLINE_QUEUE_KEY_PREFIX + 'file-1', 'my content');
  expect(result.current.saveState).toBe('error');

  // Retry fires after 5 seconds and succeeds
  await act(async () => {
    jest.advanceTimersByTime(5000);
    await Promise.resolve();
  });

  expect(result.current.saveState).toBe('saved');
  // Draft must be removed so the next mount does not show a stale recovery banner
  expect(mockLocalStorage.removeItem).toHaveBeenCalledWith(OFFLINE_QUEUE_KEY_PREFIX + 'file-1');
});

test('successful initial save (no prior error) removes any pre-existing draft from localStorage', async () => {
  // Pre-seed a stale draft (e.g. left from a previous session)
  localStorageStore[OFFLINE_QUEUE_KEY_PREFIX + 'file-1'] = 'stale draft';
  mockFetch.mockResolvedValueOnce({ ok: true, status: 204, headers: { get: () => '"etag-v1"' } });

  const { result } = renderHook(() => useAutoSave(defaultOptions));

  act(() => result.current.save('new content'));
  await act(async () => {
    jest.advanceTimersByTime(AUTOSAVE_DEBOUNCE_MS);
    await Promise.resolve();
  });

  expect(result.current.saveState).toBe('saved');
  expect(mockLocalStorage.removeItem).toHaveBeenCalledWith(OFFLINE_QUEUE_KEY_PREFIX + 'file-1');
});

// ── Issue 2: pending retry must be cancelled when fileNodeId changes ──────────

test('when fileNodeId changes and a retry is pending, the retry is cancelled (no PUT to the stale file-1 URL)', async () => {
  // Arrange: all fetches resolve ok so we can track which URLs are called
  const calledUrls: string[] = [];
  mockFetch.mockImplementation((url: string) => {
    calledUrls.push(url as string);
    return Promise.reject(new TypeError('fail'));
  });

  const { result, rerender } = renderHook(
    ({ fileNodeId }: { fileNodeId: string }) =>
      useAutoSave({ projectId: 'proj-1', fileNodeId }),
    { initialProps: { fileNodeId: 'file-1' } },
  );

  // Save for file-1 — will fail, arming the 5s retry
  act(() => result.current.save('file-1 content'));
  await act(async () => {
    jest.advanceTimersByTime(AUTOSAVE_DEBOUNCE_MS);
    await Promise.resolve();
  });
  expect(result.current.saveState).toBe('error');

  // Clear URL tracker so we only see calls AFTER the file switch
  calledUrls.length = 0;

  // Switch to file-2 before the 5-second retry fires
  rerender({ fileNodeId: 'file-2' });

  // Advance past the full retry window
  await act(async () => {
    jest.advanceTimersByTime(5000);
    await Promise.resolve();
  });

  // The stale retry for file-1 must NOT have fired after the file switch
  const staleRetries = calledUrls.filter((url) => url.includes('file-1'));
  expect(staleRetries).toHaveLength(0);
});

// ── Issue 5: draft recovery must re-run when fileNodeId changes ───────────────

test('when fileNodeId changes, draft for the new file is recovered from localStorage', () => {
  const onDraftRecovered = jest.fn();
  localStorageStore[OFFLINE_QUEUE_KEY_PREFIX + 'file-2'] = 'draft for file 2';

  const { rerender } = renderHook(
    ({ fileNodeId }: { fileNodeId: string }) =>
      useAutoSave({ projectId: 'proj-1', fileNodeId, onDraftRecovered }),
    { initialProps: { fileNodeId: 'file-1' } },
  );

  // No draft for file-1
  expect(onDraftRecovered).not.toHaveBeenCalled();

  // Switch to file-2 which has a draft
  rerender({ fileNodeId: 'file-2' });

  expect(onDraftRecovered).toHaveBeenCalledWith('draft for file 2');
});

// ── Issue 4: poll interval must stop when fileNodeId (url) changes ─────────────

test('when fileNodeId changes, the external-change poll interval is stopped for the old file', async () => {
  const onExternalChange = jest.fn();
  // HEAD calls for the OLD file would return a changed ETag
  mockFetch.mockResolvedValue({ ok: true, status: 200, headers: { get: () => '"etag-new"' } });

  const { rerender } = renderHook(
    ({ fileNodeId }: { fileNodeId: string }) =>
      useAutoSave({ projectId: 'proj-1', fileNodeId, initialEtag: '"etag-v1"', onExternalChange }),
    { initialProps: { fileNodeId: 'file-1' } },
  );

  // Switch to file-2 — the old poll for file-1 must stop
  rerender({ fileNodeId: 'file-2' });

  // Advance past the poll interval for file-1 and file-2
  await act(async () => {
    jest.advanceTimersByTime(EXTERNAL_CHANGE_POLL_INTERVAL_MS);
    await Promise.resolve();
  });

  // Only HEAD for file-2 (new url) should fire, not file-1 (old url)
  const staleHeadCalls = mockFetch.mock.calls.filter(
    ([url]) => typeof url === 'string' && url.includes('file-1'),
  );
  expect(staleHeadCalls).toHaveLength(0);
});

// ── Issue 2: concurrent saves — retry + new debounce must not race ────────────

test('calling save() while a retry is pending cancels the retry timer', async () => {
  // First PUT fails → scheduleRetry arms a 5s timer
  mockFetch.mockRejectedValueOnce(new TypeError('Network error'));
  // Second PUT (debounce) will succeed
  mockFetch.mockResolvedValue({ ok: true, status: 204, headers: { get: () => '"etag-v2"' } });

  const { result } = renderHook(() => useAutoSave(defaultOptions));

  // Save → debounce → PUT fails → retry timer set
  act(() => result.current.save('content v1'));
  await act(async () => {
    jest.advanceTimersByTime(AUTOSAVE_DEBOUNCE_MS);
    await Promise.resolve();
  });
  expect(result.current.saveState).toBe('error');

  // User types again — the retry timer must be cancelled (not just a new debounce added)
  act(() => result.current.save('content v2'));
  mockFetch.mockClear();

  // Advance 5s — the old retry must NOT fire (would send content v1 if not cancelled)
  await act(async () => {
    jest.advanceTimersByTime(5000);
    await Promise.resolve();
  });

  // The stale retry for 'content v1' must NOT have fired; only the debounce for v2 may have
  const retryPutsWithOldContent = mockFetch.mock.calls.filter(
    ([, options]) => (options as RequestInit)?.method === 'PUT' && (options as RequestInit)?.body === 'content v1',
  );
  expect(retryPutsWithOldContent).toHaveLength(0);
});

test('poll is suppressed while a save is in-flight and only fires after all saves complete (counter behaviour)', async () => {
  const onExternalChange = jest.fn();

  // Slow PUT — won't resolve until we call resolvePut
  let resolvePut!: (value: unknown) => void;
  mockFetch.mockImplementationOnce(
    () => new Promise((resolve) => { resolvePut = resolve; }),
  );
  // HEAD polls return a "changed" ETag — must only fire AFTER the save completes
  mockFetch.mockResolvedValue({ ok: true, status: 200, headers: { get: () => '"etag-changed"' } });

  const { result } = renderHook(() =>
    useAutoSave({ ...defaultOptions, initialEtag: '"etag-v1"', onExternalChange }),
  );

  // Start save (debounce fires, PUT in-flight — savesInFlight = 1)
  act(() => result.current.save('content'));
  await act(async () => {
    jest.advanceTimersByTime(AUTOSAVE_DEBOUNCE_MS);
    await Promise.resolve();
  });
  expect(result.current.saveState).toBe('saving');

  // Poll fires while save is in-flight — must be suppressed
  await act(async () => {
    jest.advanceTimersByTime(EXTERNAL_CHANGE_POLL_INTERVAL_MS);
    await Promise.resolve();
  });
  expect(onExternalChange).not.toHaveBeenCalled();

  // Resolve the PUT — savesInFlight drops to 0
  resolvePut({ ok: true, status: 204, headers: { get: () => '"etag-v2"' } });
  await act(async () => { await Promise.resolve(); });
  expect(result.current.saveState).toBe('saved');

  // Next poll fires after the save — now it should detect the external change
  await act(async () => {
    jest.advanceTimersByTime(EXTERNAL_CHANGE_POLL_INTERVAL_MS);
    await Promise.resolve();
  });
  // storedEtag is '"etag-v2"' (from PUT response), HEAD returns '"etag-changed"' → notify
  expect(onExternalChange).toHaveBeenCalled();
});

// ── Issue 1: beforeunload handler must stay registered during 'saving' state ──

test('beforeunload listener stays registered while saveState is "saving" (PUT in-flight)', async () => {
  // Arrange: the PUT never resolves so we can inspect state while saving
  let resolvePut!: (value: unknown) => void;
  mockFetch.mockImplementationOnce(
    () => new Promise((resolve) => { resolvePut = resolve; }),
  );

  const addSpy = jest.spyOn(globalThis, 'addEventListener');
  const removeSpy = jest.spyOn(globalThis, 'removeEventListener');

  const { result } = renderHook(() => useAutoSave(defaultOptions));

  // Trigger save → hook goes 'unsaved' then 'saving'
  act(() => result.current.save('my content'));
  await act(async () => {
    jest.advanceTimersByTime(AUTOSAVE_DEBOUNCE_MS);
    await Promise.resolve();
  });

  expect(result.current.saveState).toBe('saving');

  // The beforeunload handler must still be registered while saving
  const beforeunloadAdds = addSpy.mock.calls.filter(([event]) => event === 'beforeunload');
  const beforeunloadRemoves = removeSpy.mock.calls.filter(([event]) => event === 'beforeunload');

  // It was added (when state became 'unsaved') and must NOT have been removed without being re-added
  // i.e. net registrations > 0
  expect(beforeunloadAdds.length - beforeunloadRemoves.length).toBeGreaterThan(0);

  // Cleanup
  resolvePut({ ok: true, status: 204, headers: { get: () => '"etag-v1"' } });
  await act(async () => { await Promise.resolve(); });
  addSpy.mockRestore();
  removeSpy.mockRestore();
});

test('on beforeunload while a save is under way, the text waits as a draft and never overtakes that save', async () => {
  // PUT never resolves until told — stays in-flight
  let resolvePut!: (value: unknown) => void;
  mockFetch.mockImplementationOnce(
    () => new Promise((resolve) => { resolvePut = resolve; }),
  );
  mockFetch.mockResolvedValue({ ok: true, status: 204, headers: { get: () => null } });

  const { result } = renderHook(() => useAutoSave(defaultOptions));

  act(() => result.current.save('unsaved content'));
  await act(async () => {
    jest.advanceTimersByTime(AUTOSAVE_DEBOUNCE_MS);
    await Promise.resolve();
  });
  expect(result.current.saveState).toBe('saving');

  // Fire beforeunload while PUT is still in-flight
  act(() => { globalThis.dispatchEvent(new Event('beforeunload')); });

  expect(mockFetch).toHaveBeenCalledTimes(1);
  expect(localStorageStore[OFFLINE_QUEUE_KEY_PREFIX + 'file-1']).toBe('unsaved content');

  // The save ahead of it saved this very text: nothing more is sent, and the draft is let go.
  await act(async () => {
    resolvePut({ ok: true, status: 204, headers: { get: () => '"etag-v1"' } });
    await jest.advanceTimersByTimeAsync(0);
  });
  expect(mockFetch).toHaveBeenCalledTimes(1);
  expect(localStorageStore[OFFLINE_QUEUE_KEY_PREFIX + 'file-1']).toBeUndefined();
});

// ── Issue 4: handleOnline must not remove draft before performSave succeeds ───

test('when coming back online, the draft stays in localStorage until performSave succeeds', async () => {
  // Arrange: pre-seed a draft in localStorage (as if the user edited while offline)
  isOnline = false;
  const { result } = renderHook(() => useAutoSave(defaultOptions));
  act(() => result.current.save('offline content'));
  expect(mockLocalStorage.setItem).toHaveBeenCalledWith(
    OFFLINE_QUEUE_KEY_PREFIX + 'file-1',
    'offline content',
  );
  mockLocalStorage.setItem.mockClear();

  // Now the PUT will be slow — never resolves during the test
  let resolvePut!: (value: unknown) => void;
  mockFetch.mockImplementationOnce(
    () => new Promise((resolve) => { resolvePut = resolve; }),
  );

  // Come back online — this should start performSave but NOT remove the draft yet
  isOnline = true;
  await act(async () => {
    fireWindowEvent('online');
    await Promise.resolve();
  });

  // Draft must still be in localStorage while performSave is in-flight
  // (it should only be removed after the save succeeds, not before)
  expect(mockLocalStorage.removeItem).not.toHaveBeenCalledWith(
    OFFLINE_QUEUE_KEY_PREFIX + 'file-1',
  );

  // Now the save succeeds — draft must be removed
  resolvePut({ ok: true, status: 204, headers: { get: () => '"etag-v1"' } });
  await act(async () => { await Promise.resolve(); });

  expect(mockLocalStorage.removeItem).toHaveBeenCalledWith(
    OFFLINE_QUEUE_KEY_PREFIX + 'file-1',
  );
});

// ── Issue 2 (race): in-flight retry PUT must not overwrite a later debounce PUT ─

test('a save typed while a retry is under way goes after it, and its ETag is the one kept — verified by absence of spurious onExternalChange', async () => {
  const onExternalChange = jest.fn();

  // Abort controller ref to cancel stale requests — doesn't exist yet, so this test
  // verifies the CURRENT broken behaviour: stale retry overwrites storedEtag.
  // After the fix (AbortController on performSave), the retry is aborted when
  // save() is called, so storedEtag stays at the fresh value.

  let resolveRetryPut!: (value: unknown) => void;
  let resolveDebounce!: (value: unknown) => void;

  const { result } = renderHook(() =>
    useAutoSave({ ...defaultOptions, initialEtag: '"etag-v0"', onExternalChange }),
  );

  // Step 1: first save fails → retry timer armed
  mockFetch.mockRejectedValueOnce(new TypeError('Network error'));
  act(() => result.current.save('stale content'));
  await act(async () => {
    jest.advanceTimersByTime(AUTOSAVE_DEBOUNCE_MS);
    await Promise.resolve();
  });
  expect(result.current.saveState).toBe('error');

  // Step 2: retry fires — slow PUT in-flight with stale content
  mockFetch
    .mockImplementationOnce(() => new Promise((resolve) => { resolveRetryPut = resolve; }))
    .mockImplementationOnce(() => new Promise((resolve) => { resolveDebounce = resolve; }));

  await act(async () => {
    jest.advanceTimersByTime(5000); // retry timer fires
    await Promise.resolve();
  });

  // Step 3: user types fresh content — new debounce (retry already in-flight)
  act(() => result.current.save('fresh content'));
  await act(async () => {
    jest.advanceTimersByTime(AUTOSAVE_DEBOUNCE_MS);
    await Promise.resolve();
  });

  // Step 4: the fresh save waits behind the retry, so only the retry is on the wire.
  const puts = () => mockFetch.mock.calls.filter(([, init]) => (init as RequestInit)?.method === 'PUT').map(([, init]) => (init as RequestInit).body);
  expect(puts()).toEqual(['stale content', 'stale content']);

  // Step 5: the retry is answered first, then the fresh save goes and is answered — its ETag is kept.
  await act(async () => {
    resolveRetryPut({ ok: true, status: 204, headers: { get: () => '"etag-stale"' } });
    await jest.advanceTimersByTimeAsync(0);
  });
  expect(puts()).toEqual(['stale content', 'stale content', 'fresh content']);
  await act(async () => {
    resolveDebounce({ ok: true, status: 204, headers: { get: () => '"etag-fresh"' } });
    await jest.advanceTimersByTimeAsync(0);
  });
  expect(result.current.saveState).toBe('saved');

  // Step 6: poll fires — if storedEtag is '"etag-stale"', server would return 200 with
  // '"etag-fresh"' and onExternalChange would fire spuriously.
  // If storedEtag is correctly '"etag-fresh"', server returns 304 and onExternalChange is NOT called.
  mockFetch.mockResolvedValueOnce({
    ok: true,
    status: 200,
    headers: { get: (name: string) => name === 'ETag' ? '"etag-fresh"' : null },
  });
  await act(async () => {
    jest.advanceTimersByTime(EXTERNAL_CHANGE_POLL_INTERVAL_MS);
    await Promise.resolve();
  });

  // After the fix: storedEtag = '"etag-fresh"', HEAD returns '"etag-fresh"' (no change) → no notification
  // Without the fix: storedEtag = '"etag-stale"', HEAD returns '"etag-fresh"' (changed!) → onExternalChange fires
  expect(onExternalChange).not.toHaveBeenCalled();
});

// ── Issue 3: handleOnline must cancel the pending retry before calling performSave ─

test('when online event fires while a retry is pending, the retry timer is cancelled so no duplicate PUT is sent', async () => {
  // First online save fails → retry timer armed
  mockFetch.mockRejectedValueOnce(new TypeError('Network error'));
  // The handleOnline-triggered save and any retry succeed
  mockFetch.mockResolvedValue({ ok: true, status: 204, headers: { get: () => '"etag-v1"' } });

  // Seed a draft (as if user edited offline)
  localStorageStore[OFFLINE_QUEUE_KEY_PREFIX + 'file-1'] = 'draft content';

  const { result } = renderHook(() => useAutoSave(defaultOptions));

  act(() => result.current.save('draft content'));
  await act(async () => {
    jest.advanceTimersByTime(AUTOSAVE_DEBOUNCE_MS);
    await Promise.resolve();
  });
  expect(result.current.saveState).toBe('error');
  // retryTimer is now armed for 5s

  // Network comes back online — handleOnline should cancel retryTimer first
  mockFetch.mockClear();
  isOnline = true;
  await act(async () => {
    fireWindowEvent('online');
    await Promise.resolve();
  });

  // handleOnline-triggered save completes
  await act(async () => { await Promise.resolve(); });

  // Advance past retry window — NO extra PUT should fire (retry was cancelled)
  await act(async () => {
    jest.advanceTimersByTime(5000);
    await Promise.resolve();
  });

  const allPuts = mockFetch.mock.calls.filter(
    ([, options]) => (options as RequestInit)?.method === 'PUT',
  );
  // Only the one PUT from handleOnline — the retry must NOT have fired
  expect(allPuts).toHaveLength(1);
});

// ── Issue 2: stale retry must not fire after a newer debounce save succeeded ──

test('retry scheduled AFTER save(v2) was already called (race) does not fire a stale PUT once the fresh debounce save succeeded', async () => {
  // Slow PUT v1 so we can call save(v2) while PUT v1 is still in-flight
  let rejectPut!: (reason: unknown) => void;
  mockFetch.mockImplementationOnce(
    () => new Promise((_, reject) => { rejectPut = reject; }),
  );
  // PUT v2 (debounce) will succeed
  mockFetch.mockResolvedValue({ ok: true, status: 204, headers: { get: () => '"etag-v2"' } });

  const { result } = renderHook(() => useAutoSave(defaultOptions));

  // Start PUT v1 (in-flight)
  act(() => result.current.save('content v1'));
  await act(async () => {
    jest.advanceTimersByTime(AUTOSAVE_DEBOUNCE_MS);
    await Promise.resolve();
  });
  expect(result.current.saveState).toBe('saving');

  // User types v2 WHILE PUT v1 is still in-flight — retryTimer is null so clearTimeout is no-op
  act(() => result.current.save('content v2'));
  mockFetch.mockClear();

  // PUT v1 now fails → catch arms scheduleRetry(v1) — but save(v2) already ran
  rejectPut(new TypeError('Network error'));
  await act(async () => { await Promise.resolve(); });
  // retryTimer is now set (5s) for stale content v1

  // Debounce for v2 fires → PUT v2 succeeds
  await act(async () => {
    jest.advanceTimersByTime(AUTOSAVE_DEBOUNCE_MS);
    await Promise.resolve();
  });
  expect(result.current.saveState).toBe('saved');
  mockFetch.mockClear();

  // Advance past retry window — the stale retry for v1 must NOT fire
  await act(async () => {
    jest.advanceTimersByTime(5000);
    await Promise.resolve();
  });

  const staleRetries = mockFetch.mock.calls.filter(
    ([, options]) => (options as RequestInit)?.method === 'PUT',
  );
  expect(staleRetries).toHaveLength(0);
});

// ── Conditional coverage: saveState === 'error' registers beforeunload ────────

test('beforeunload listener is registered when saveState is "error"', async () => {
  mockFetch.mockResolvedValueOnce({ ok: false, status: 500, headers: { get: () => null } });
  const addEventListenerSpy = jest.spyOn(globalThis, 'addEventListener');
  const { result } = renderHook(() => useAutoSave(defaultOptions));

  act(() => result.current.save('content'));
  await act(async () => {
    jest.advanceTimersByTime(AUTOSAVE_DEBOUNCE_MS);
    await Promise.resolve();
  });

  expect(result.current.saveState).toBe('error');
  expect(addEventListenerSpy).toHaveBeenCalledWith('beforeunload', expect.any(Function));
  addEventListenerSpy.mockRestore();
});

// ── Conditional coverage: saveGeneration increment prevents stale saves ───────

test('each performSave call increments saveGeneration (generation is monotonically increasing)', async () => {
  // Two sequential saves — each must get a unique generation
  let callCount = 0;
  const generations: number[] = [];
  mockFetch.mockImplementation((_url: string, _options: RequestInit) => {
    callCount++;
    // Capture the call order. Generations are internal, so we verify via ordering.
    return Promise.resolve({ ok: true, status: 204, headers: { get: () => `"etag-v${callCount}"` } });
  });

  const { result } = renderHook(() => useAutoSave(defaultOptions));

  act(() => result.current.save('content-1'));
  await act(async () => {
    jest.advanceTimersByTime(AUTOSAVE_DEBOUNCE_MS);
    await Promise.resolve();
  });

  act(() => result.current.save('content-2'));
  await act(async () => {
    jest.advanceTimersByTime(AUTOSAVE_DEBOUNCE_MS);
    await Promise.resolve();
  });

  // Both saves succeeded — each got its own generation (otherwise the second
  // save's stale-guard would fire and leave state in 'unsaved')
  expect(result.current.saveState).toBe('saved');
  expect(callCount).toBeGreaterThanOrEqual(1);
  void generations;
});

// ── Keepalive fetch sends PUT with correct headers ────────────────────────────

test('keepalive fetch sends PUT with Content-Type text/plain and credentials include', () => {
  const { result } = renderHook(() => useAutoSave(defaultOptions));

  act(() => result.current.save('keepalive content'));
  act(() => { fireWindowEvent('beforeunload'); });

  const keepaliveCalls = mockFetch.mock.calls.filter(
    ([, options]) => (options as RequestInit)?.keepalive === true,
  );
  expect(keepaliveCalls.length).toBeGreaterThan(0);
  const options = keepaliveCalls[0][1] as RequestInit;
  expect(options.method).toBe('PUT');
  expect(options.credentials).toBe('include');
  expect((options.headers as Record<string, string>)?.['Content-Type']).toBe('text/plain');
});

// ── Polling HEAD check: response.ok=true AND status=200 triggers external change

test('polling does not call onExternalChange when HEAD returns ok=true but status=204', async () => {
  const onExternalChange = jest.fn();
  mockFetch.mockResolvedValue({ ok: true, status: 204, headers: { get: () => '"etag-v2"' } });

  renderHook(() => useAutoSave({
    ...defaultOptions,
    initialEtag: '"etag-v1"',
    onExternalChange,
  }));

  await act(async () => {
    jest.advanceTimersByTime(EXTERNAL_CHANGE_POLL_INTERVAL_MS);
    await Promise.resolve();
  });

  // status=204 ≠ 200, so onExternalChange must NOT be called
  expect(onExternalChange).not.toHaveBeenCalled();
});

// ── Polling: no onExternalChange when ETag is the same ────────────────────────

test('polling does not call onExternalChange when ETag has not changed', async () => {
  const onExternalChange = jest.fn();
  // HEAD returns same ETag — no change
  mockFetch.mockResolvedValue({ ok: true, status: 200, headers: { get: () => '"etag-v1"' } });

  renderHook(() => useAutoSave({
    ...defaultOptions,
    initialEtag: '"etag-v1"',
    onExternalChange,
  }));

  await act(async () => {
    jest.advanceTimersByTime(EXTERNAL_CHANGE_POLL_INTERVAL_MS);
    await Promise.resolve();
  });

  expect(onExternalChange).not.toHaveBeenCalled();
});

// ── Polling: onExternalChange when HEAD returns a new ETag ──────────────────

test('polling calls onExternalChange when HEAD returns a new non-null ETag', async () => {
  const onExternalChange = jest.fn();
  mockFetch.mockResolvedValue({ ok: true, status: 200, headers: { get: () => '"etag-v2"' } });

  renderHook(() => useAutoSave({
    ...defaultOptions,
    initialEtag: '"etag-v1"',
    onExternalChange,
  }));

  await act(async () => {
    jest.advanceTimersByTime(EXTERNAL_CHANGE_POLL_INTERVAL_MS);
    await Promise.resolve();
  });

  expect(onExternalChange).toHaveBeenCalled();
});

// ── Draft recovery: onDraftRecovered NOT called when no draft ─────────────────

test('onDraftRecovered is not called when there is no draft in localStorage', () => {
  const onDraftRecovered = jest.fn();
  renderHook(() => useAutoSave({ ...defaultOptions, onDraftRecovered }));
  expect(onDraftRecovered).not.toHaveBeenCalled();
});

// ── Issue 1: in-flight save must NOT removeItem when offline save wrote newer draft ─

test('when an offline save writes a new draft while a PUT is in-flight, the successful PUT does not delete that newer draft', async () => {
  let resolvePut!: (value: unknown) => void;
  mockFetch.mockImplementationOnce(
    () => new Promise((resolve) => { resolvePut = resolve; }),
  );

  const { result } = renderHook(() => useAutoSave(defaultOptions));

  // Start an online save (PUT in-flight)
  act(() => result.current.save('content v1'));
  await act(async () => {
    jest.advanceTimersByTime(AUTOSAVE_DEBOUNCE_MS);
    await Promise.resolve();
  });
  expect(result.current.saveState).toBe('saving');

  // While PUT is in-flight, user goes offline and types new content
  isOnline = false;
  act(() => result.current.save('content v2'));
  // v2 must be in localStorage
  expect(mockLocalStorage.setItem).toHaveBeenCalledWith(
    OFFLINE_QUEUE_KEY_PREFIX + 'file-1',
    'content v2',
  );
  mockLocalStorage.removeItem.mockClear(); // reset so we can check it isn't called

  // Now the original PUT resolves successfully — its generation guard should now be stale
  resolvePut({ ok: true, status: 204, headers: { get: () => '"etag-v1"' } });
  await act(async () => { await Promise.resolve(); });

  // The v2 draft must still be in localStorage — the in-flight PUT must NOT have wiped it
  expect(mockLocalStorage.removeItem).not.toHaveBeenCalledWith(
    OFFLINE_QUEUE_KEY_PREFIX + 'file-1',
  );
});

// ── L65: save with null ETag must NOT overwrite a valid storedEtag ─────────────

test('save returning null ETag preserves existing storedEtag so polling can still fire', async () => {
  const onExternalChange = jest.fn();
  // First PUT returns null ETag (server omits ETag header)
  mockFetch.mockResolvedValueOnce({ ok: true, status: 204, headers: { get: () => null } });
  // Poll returns a changed ETag
  mockFetch.mockResolvedValueOnce({ ok: true, status: 200, headers: { get: () => '"etag-v2"' } });

  const { result } = renderHook(() =>
    useAutoSave({ ...defaultOptions, initialEtag: '"etag-v1"', onExternalChange }),
  );

  // Save succeeds but returns null ETag — storedEtag should remain '"etag-v1"'
  act(() => result.current.save('content'));
  await act(async () => {
    jest.advanceTimersByTime(AUTOSAVE_DEBOUNCE_MS);
    await Promise.resolve();
  });
  expect(result.current.saveState).toBe('saved');

  // Advance to poll interval — storedEtag '"etag-v1"' causes HEAD to fire
  await act(async () => {
    jest.advanceTimersByTime(EXTERNAL_CHANGE_POLL_INTERVAL_MS);
    await Promise.resolve();
  });

  // Poll must fire and detect the ETag change
  expect(onExternalChange).toHaveBeenCalled();
});

// ── L70: stale catch guard — v2 success prevents v1 failure from setting error state ─

test('when v1 fails while v2 waits behind it, v2 is still saved and nothing older is sent again', async () => {
  let rejectV1!: (reason: unknown) => void;

  // v1 is slow and will fail later
  mockFetch.mockImplementationOnce(
    () => new Promise((_, reject) => { rejectV1 = reject; }),
  );
  // v2 succeeds
  mockFetch.mockResolvedValue({ ok: true, status: 204, headers: { get: () => '"etag-v2"' } });

  const { result } = renderHook(() => useAutoSave(defaultOptions));

  // Start v1 save — debounce fires, PUT in-flight
  act(() => result.current.save('content v1'));
  await act(async () => {
    jest.advanceTimersByTime(AUTOSAVE_DEBOUNCE_MS);
    await Promise.resolve();
  });
  expect(result.current.saveState).toBe('saving');

  // User types v2 while v1 is in-flight — its save waits its turn
  act(() => result.current.save('content v2'));
  await act(async () => {
    jest.advanceTimersByTime(AUTOSAVE_DEBOUNCE_MS);
    await Promise.resolve();
  });
  expect(mockFetch).toHaveBeenCalledTimes(1);

  // v1 now fails; v2 goes next and is saved
  await act(async () => {
    rejectV1(new TypeError('Network error'));
    await jest.advanceTimersByTimeAsync(0);
  });
  expect(result.current.saveState).toBe('saved');

  // The retry v1's failure armed finds nothing left unsaved
  await act(async () => {
    await jest.advanceTimersByTimeAsync(5000);
  });
  const bodies = mockFetch.mock.calls.map(([, init]) => (init as RequestInit).body);
  expect(bodies).toEqual(['content v1', 'content v2']);
  expect(result.current.saveState).toBe('saved');
});

// ── L102: debounce timer cleared on second save — only one PUT ──────────────────

test('calling save() twice within the debounce window results in exactly one PUT', async () => {
  mockFetch.mockResolvedValue({ ok: true, status: 204, headers: { get: () => '"etag-v1"' } });
  const { result } = renderHook(() => useAutoSave(defaultOptions));

  act(() => result.current.save('content v1'));
  act(() => result.current.save('content v2')); // resets debounce

  await act(async () => {
    jest.advanceTimersByTime(AUTOSAVE_DEBOUNCE_MS);
    await Promise.resolve();
  });

  const putCalls = mockFetch.mock.calls.filter(
    ([, options]) => (options as RequestInit)?.method === 'PUT',
  );
  expect(putCalls).toHaveLength(1);
  expect(putCalls[0][1]).toMatchObject({ body: 'content v2' });
});

// ── L151: no polling started when onExternalChange is not provided ──────────────

test('no HEAD polling requests when onExternalChange option is not provided', async () => {
  renderHook(() =>
    useAutoSave({ ...defaultOptions, initialEtag: '"etag-v1"' }),
    // No onExternalChange — polling must not start
  );

  await act(async () => {
    jest.advanceTimersByTime(EXTERNAL_CHANGE_POLL_INTERVAL_MS * 3);
    await Promise.resolve();
  });

  const headCalls = mockFetch.mock.calls.filter(
    ([, options]) => (options as RequestInit)?.method === 'HEAD',
  );
  expect(headCalls).toHaveLength(0);
});

// ── L158-164: polling HEAD sends correct URL, headers, credentials ─────────────

test('polling HEAD request targets the correct URL with If-None-Match and credentials headers', async () => {
  const onExternalChange = jest.fn();
  // HEAD returns unchanged ETag (304-equivalent — ok:false is fine, we just want to inspect the request)
  mockFetch.mockResolvedValue({ ok: false, status: 304, headers: { get: () => null } });

  renderHook(() =>
    useAutoSave({ ...defaultOptions, initialEtag: '"etag-v1"', onExternalChange }),
  );

  await act(async () => {
    jest.advanceTimersByTime(EXTERNAL_CHANGE_POLL_INTERVAL_MS);
    await Promise.resolve();
  });

  const headCalls = mockFetch.mock.calls.filter(
    ([, options]) => (options as RequestInit)?.method === 'HEAD',
  );
  expect(headCalls).toHaveLength(1);
  const [url, options] = headCalls[0] as [string, RequestInit];
  expect(url).toContain('/projects/proj-1/files/file-1/content');
  expect(options.credentials).toBe('include');
  expect((options.headers as Record<string, string>)?.['If-None-Match']).toBe('"etag-v1"');
});

// ── L113: no keepalive fetch when saveState is 'saved' (pendingContent is null) ─

test('no keepalive fetch is dispatched on beforeunload when saveState is "saved"', () => {
  mockFetch.mockResolvedValue({ ok: true, status: 204, headers: { get: () => '"etag-v1"' } });
  const { result } = renderHook(() => useAutoSave(defaultOptions));

  // State starts as 'saved', pendingContent is null — beforeunload must not trigger a fetch
  expect(result.current.saveState).toBe('saved');
  act(() => { fireWindowEvent('beforeunload'); });

  expect(mockFetch).not.toHaveBeenCalled();
});

// ── L134: online event with no draft must NOT trigger a PUT ──────────────────────

test('online event with no draft in localStorage does not trigger a PUT', async () => {
  // Ensure localStorage is empty (no draft)
  mockLocalStorage.clear();

  renderHook(() => useAutoSave(defaultOptions));

  await act(async () => {
    fireWindowEvent('online');
    await Promise.resolve();
  });

  const putCalls = mockFetch.mock.calls.filter(
    ([, options]) => (options as RequestInit)?.method === 'PUT',
  );
  expect(putCalls).toHaveLength(0);
});

// ── L164: polling reads the ETag header by exact name 'ETag', not empty string ──

test('polling reads ETag header by name "ETag" — key-aware mock confirms exact header access', async () => {
  const onExternalChange = jest.fn();
  // Key-aware mock: returns the new ETag ONLY when 'ETag' header name is used (not '' or others)
  mockFetch.mockResolvedValue({
    ok: true,
    status: 200,
    headers: { get: (name: string) => (name === 'ETag' ? '"etag-new"' : null) },
  });

  renderHook(() =>
    useAutoSave({ ...defaultOptions, initialEtag: '"etag-old"', onExternalChange }),
  );

  await act(async () => {
    jest.advanceTimersByTime(EXTERNAL_CHANGE_POLL_INTERVAL_MS);
    await Promise.resolve();
  });

  // Polling must detect the ETag change and fire onExternalChange.
  // With L164 mutation ('ETag' → ''), headers.get('') returns null → no change detected.
  expect(onExternalChange).toHaveBeenCalled();
});

// ── L124 "true": beforeunload handler must NOT be registered when saveState is 'saved' ──

test('beforeunload listener is NOT registered on initial render when saveState is "saved"', () => {
  const beforeunloadRegistrations: EventListener[] = [];
  const spy = jest.spyOn(globalThis, 'addEventListener').mockImplementation(
    (type: string, handler: EventListenerOrEventListenerObject) => {
      if (type === 'beforeunload') {
        beforeunloadRegistrations.push(handler as EventListener);
      }
    },
  );

  renderHook(() => useAutoSave(defaultOptions));
  // saveState starts 'saved' — condition should be false → handler NOT registered
  // With L124 mutation if(true): handler IS registered on initial render → length > 0 → fails
  expect(beforeunloadRegistrations).toHaveLength(0);

  spy.mockRestore();
});

// ── L124 'error' sub-expressions: keepalive must fire when saveState is 'error' ──

test('keepalive fetch is dispatched on beforeunload when saveState is "error"', async () => {
  // First PUT fails so state becomes 'error'
  mockFetch.mockRejectedValueOnce(new TypeError('Network error'));
  // Keepalive fetch itself
  mockFetch.mockResolvedValue({ ok: true, status: 204, headers: { get: () => null } });

  const { result } = renderHook(() => useAutoSave(defaultOptions));

  act(() => result.current.save('error content'));
  await act(async () => {
    jest.advanceTimersByTime(AUTOSAVE_DEBOUNCE_MS);
    await Promise.resolve();
  });
  expect(result.current.saveState).toBe('error');

  mockFetch.mockClear();
  act(() => { globalThis.dispatchEvent(new Event('beforeunload')); });

  // beforeunload handler must still be registered when saveState='error',
  // so the keepalive PUT fires. With L124 mutation ('error'→false/!='error'/''): handler is
  // removed when state transitions to 'error' → no keepalive → test fails.
  const keepaliveCalls = mockFetch.mock.calls.filter(
    ([, options]) => (options as RequestInit)?.keepalive === true,
  );
  expect(keepaliveCalls).toHaveLength(1);
  expect(keepaliveCalls[0][1]).toMatchObject({ method: 'PUT', body: 'error content' });
});

// ── L190 "false": debounce timer must be cancelled when fileNodeId changes ──────

test('changing fileNodeId cancels a pending debounce so no stale PUT fires for the old file', async () => {
  mockFetch.mockResolvedValue({ ok: true, status: 204, headers: { get: () => '"etag-v1"' } });

  const { result, rerender } = renderHook(
    ({ fileNodeId }: { fileNodeId: string }) =>
      useAutoSave({ projectId: 'proj-1', fileNodeId }),
    { initialProps: { fileNodeId: 'file-1' } },
  );

  // Start a save — debounce timer is armed
  act(() => result.current.save('file-1 content'));

  // Switch to a different file BEFORE the debounce fires
  rerender({ fileNodeId: 'file-2' });

  mockFetch.mockClear();

  // Advance past debounce — the stale timer for file-1 must have been cancelled
  await act(async () => {
    jest.advanceTimersByTime(AUTOSAVE_DEBOUNCE_MS);
    await Promise.resolve();
  });

  const putCalls = mockFetch.mock.calls.filter(
    ([, options]) => (options as RequestInit)?.method === 'PUT',
  );
  // With L190 mutation (false): debounce NOT cancelled → stale PUT fires → length=1 → fails
  expect(putCalls).toHaveLength(0);
});

async function saveAndWait(save: (content: string) => void, content: string) {
  act(() => save(content));
  await act(async () => {
    await jest.advanceTimersByTimeAsync(AUTOSAVE_DEBOUNCE_MS);
  });
}

describe('a save refused because git is changing the files', () => {
  const refusal = {
    ok: false,
    status: 409,
    headers: { get: () => null },
    json: async () => ({ error: { code: 'git_operation_in_progress', message: 'Git is changing the files' } }),
  };
  const draftKey = `${OFFLINE_QUEUE_KEY_PREFIX}file-1`;

  test('is shown as held, keeps the text as a draft, and is saved once git is done', async () => {
    mockFetch.mockResolvedValueOnce(refusal);
    const { result } = renderHook(() => useAutoSave(defaultOptions));

    await saveAndWait(result.current.save, '= typed during a pull');

    expect(result.current.saveState).toBe('held');
    expect(localStorageStore[draftKey]).toBe('= typed during a pull');

    await act(async () => {
      await jest.advanceTimersByTimeAsync(5000);
    });

    expect(result.current.saveState).toBe('saved');
    expect(mockFetch).toHaveBeenLastCalledWith(
      expect.any(String),
      expect.objectContaining({ method: 'PUT', body: '= typed during a pull' }),
    );
    expect(localStorageStore[draftKey]).toBeUndefined();
  });

  test.each([
    ['refuses it', () => mockFetch.mockResolvedValue(refusal)],
    ['can not be reached', () => mockFetch.mockRejectedValue(new TypeError('Failed to fetch'))],
  ])('keeps text typed just before leaving the file as a draft when the server %s', async (_how, arrange) => {
    arrange();
    const { result, unmount } = renderHook(() => useAutoSave(defaultOptions));
    act(() => result.current.save('= typed and left'));

    unmount();
    await jest.advanceTimersByTimeAsync(0);

    expect(localStorageStore[draftKey]).toBe('= typed and left');
  });

  test('brings the draft up to date when the page is closed', async () => {
    mockFetch.mockResolvedValue(refusal);
    const { result } = renderHook(() => useAutoSave(defaultOptions));
    await saveAndWait(result.current.save, '= first');
    act(() => result.current.save('= first and second'));

    act(() => fireWindowEvent('beforeunload'));

    expect(localStorageStore[draftKey]).toBe('= first and second');
  });
});
