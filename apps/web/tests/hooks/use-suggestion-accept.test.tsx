import { act, renderHook } from '@testing-library/react';
import { AGENT_CHANGE_TEXT_MAX_LEN, DECIDED_SUGGESTIONS_MAX, UNDO_ACCEPT_BODY_MAX_BYTES, undoAcceptSuggestionsSchema } from '@asciidocollab/shared';
import { UNDO_OFFER_MS, useSuggestionAccept, type SeenSuggestion } from '@/hooks/use-suggestion-accept';

const AT = '2026-12-20T12:00:00.000Z';

/** The body of the n-th request. */
function bodyOf(call: number): unknown {
  return JSON.parse(String(fetchMock.mock.calls[call]?.[1]?.body));
}

/** An answer of the server. */
function answer(body: unknown): Partial<Response> {
  return { ok: true, status: 200, json: async () => body };
}

function seen(...ids: string[]): SeenSuggestion[] {
  return ids.map((id) => ({ id, updatedAt: AT }));
}

const ACCEPTED = {
  accepted: [{ id: 's1', fileId: 'f1', range: 'AAEC', text: 'new', replaced: 'old' }],
  acceptedFiles: [],
  outdated: [{ id: 's2', current: 'odd' }],
  skipped: [{ id: 's3', reason: 'missing' }],
};

const fetchMock = jest.fn();
const onDecided = jest.fn();

function start() {
  return renderHook(() => useSuggestionAccept('p1', onDecided)).result;
}

beforeEach(() => {
  jest.useFakeTimers();
  fetchMock.mockReset();
  onDecided.mockReset();
  globalThis.fetch = fetchMock;
});

afterEach(() => jest.useRealTimers());

/** The answer to accepting one suggestion, whose range is its id. */
const accepted = (id: string) => ({ accepted: [{ id, fileId: 'f1', range: id, text: 'n', replaced: 'o' }], acceptedFiles: [], outdated: [], skipped: [] });

/** Whether the browser would ask before leaving the page now. */
function asksBeforeLeaving(): boolean {
  const event = new Event('beforeunload', { cancelable: true });
  globalThis.dispatchEvent(event);
  return event.defaultPrevented;
}

/** Stands where a promise's own resolver goes. */
function unset(): void {}

/**
 * Has the server take 20 undo requests a minute, after an accept of 5000 changes, and answer 429 with the time left.
 *
 * @returns The hook, and the ranges each request that was taken carried.
 */
async function startLimitedUndo() {
  const ids = Array.from({ length: 5000 }, (_, index) => `s${index}`);
  const taken: string[][] = [];
  let windowEnds = 0;
  let used = 0;
  fetchMock.mockImplementation(async (url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    if (url.endsWith('/accept')) {
      const items: SeenSuggestion[] = body.items;
      return answer({ ...accepted('a'), accepted: items.flatMap(({ id }) => accepted(id).accepted) });
    }
    if (Date.now() >= windowEnds) {
      windowEnds = Date.now() + 60_000;
      used = 0;
    }
    used += 1;
    if (used > 20) {
      const retryAfter = Math.ceil((windowEnds - Date.now()) / 1000);
      return { ok: false, status: 429, json: async () => ({ error: { code: 'RATE_LIMITED', message: 'Too many requests', retryAfter } }) };
    }
    const changes: { range: string }[] = body.changes;
    taken.push(changes.map(({ range }) => range));
    return answer({ undone: changes.length, left: [] });
  });
  const hook = renderHook(() => useSuggestionAccept('p1', onDecided));
  await act(() => hook.result.current.accept(seen(...ids)));
  let undoing: Promise<void> = Promise.resolve();
  await act(async () => {
    undoing = hook.result.current.undo();
    await jest.advanceTimersByTimeAsync(0);
  });
  return { ...hook, ids, taken, undoing };
}

describe('accepting', () => {
  it('sends exactly the versions shown, says what came of each and keeps the texts now there', async () => {
    fetchMock.mockResolvedValue(answer(ACCEPTED));
    const result = start();
    const item = { ...seen('s1')[0], expected: 'not sent' };
    await act(() => result.current.accept([item, ...seen('s2', 's3')]));
    expect(fetchMock.mock.calls[0]?.[0]).toContain('/projects/p1/suggestions/accept');
    expect(bodyOf(0)).toEqual({ items: seen('s1', 's2', 's3') });
    expect(result.current.notice).toEqual({ kind: 'accepted', applied: 1, outdated: 1, skipped: 1, unreached: 0, error: null });
    expect(result.current.currentTexts.get('s2')).toBe('odd');
    expect(result.current.canUndo).toBe(true);
    expect(onDecided).toHaveBeenCalledTimes(1);
  });

  it('counts the ones whose document could not be reached apart, and keeps the notice for the person to read', async () => {
    const skipped = [{ id: 's1', reason: 'unavailable' }, { id: 's2', reason: 'changed' }];
    fetchMock.mockResolvedValue(answer({ accepted: [], acceptedFiles: [], outdated: [], skipped }));
    const result = start();
    await act(() => result.current.accept(seen('s1', 's2')));
    expect(result.current.notice).toEqual({ kind: 'accepted', applied: 0, outdated: 0, skipped: 1, unreached: 1, error: null });
    act(() => jest.advanceTimersByTime(UNDO_OFFER_MS));
    expect(result.current.notice).not.toBeNull();
  });

  it('offers Undo for 20 seconds and forgets the texts then, but keeps what the person has to read', async () => {
    fetchMock.mockResolvedValue(answer(ACCEPTED));
    const result = start();
    await act(() => result.current.accept(seen('s1')));
    act(() => jest.advanceTimersByTime(UNDO_OFFER_MS - 1));
    expect(result.current.canUndo).toBe(true);
    act(() => jest.advanceTimersByTime(1));
    expect(result.current.canUndo).toBe(false);
    expect(result.current.notice).not.toBeNull();
    await act(() => result.current.undo());
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('closes a notice with nothing to act on when the offer ends', async () => {
    fetchMock.mockResolvedValue(answer({ ...ACCEPTED, outdated: [], skipped: [] }));
    const result = start();
    await act(() => result.current.accept(seen('s1')));
    act(() => jest.advanceTimersByTime(UNDO_OFFER_MS));
    expect(result.current.notice).toBeNull();
  });

  it('sends more than a request takes in several, and undoes the last of them first', async () => {
    const ids = Array.from({ length: 201 }, (_, index) => `s${index}`);
    fetchMock
      .mockResolvedValueOnce(answer({ ...accepted('a'), accepted: ids.slice(0, 200).flatMap((id) => accepted(id).accepted) }))
      .mockResolvedValueOnce(answer(accepted('s200')))
      .mockResolvedValueOnce(answer({ undone: 1, left: [] }))
      .mockResolvedValueOnce(answer({ undone: 199, left: [{ index: 3, reason: 'changed' }] }));
    const result = start();
    await act(() => result.current.accept(seen(...ids)));
    expect(result.current.notice).toMatchObject({ applied: 201 });
    await act(() => result.current.undo());
    expect(bodyOf(2)).toEqual({ changes: [{ fileId: 'f1', range: 's200', expected: 'n', replacement: 'o' }] });
    expect(bodyOf(3)).toMatchObject({ changes: { length: 200, 0: { range: 's0' } } });
    expect(result.current.notice).toEqual({ kind: 'undone', undone: 200, left: 1, error: null });
    expect(result.current.canUndo).toBe(false);
  });

  it.each([
    ['plain letters', 'a', DECIDED_SUGGESTIONS_MAX, 14],
    ['letters of three bytes', '語', DECIDED_SUGGESTIONS_MAX, 40],
    // Two changes fill a request. A full undo of these is half a gigabyte of JSON, so this one is shorter.
    ['characters JSON writes with six', '\u0001', 40, 20],
  ])('splits an undo of the longest texts of %s to fit what the server takes, losing none', async (_what, character, count, requests) => {
    const long = character.repeat(AGENT_CHANGE_TEXT_MAX_LEN);
    const ids = Array.from({ length: count }, (_, index) => `s${index}`);
    const landed = ids.map((id) => ({ id, fileId: 'f1', range: id, text: long, replaced: long }));
    // Read as they are sent: together these bodies are too large to keep.
    const sent: { bytes: number; ranges: string[] }[] = [];
    fetchMock.mockImplementation(async (url: string, init: RequestInit) => {
      if (url.endsWith('/accept')) return answer({ accepted: landed, acceptedFiles: [], outdated: [], skipped: [] });
      const body = String(init.body);
      sent.push({ bytes: Buffer.byteLength(body, 'utf8'), ranges: [...body.matchAll(/"range":"(s\d+)"/g)].map(([, range]) => range) });
      return answer({ undone: sent.at(-1)?.ranges.length, left: [] });
    });
    const result = start();
    await act(() => result.current.accept(seen(...ids)));
    await act(() => result.current.undo());
    fetchMock.mockReset();
    expect(Math.max(...sent.map(({ bytes }) => bytes))).toBeLessThanOrEqual(UNDO_ACCEPT_BODY_MAX_BYTES);
    expect(sent.toReversed().flatMap(({ ranges }) => ranges)).toEqual(ids);
    expect(sent).toHaveLength(requests);
    expect(result.current.notice).toEqual({ kind: 'undone', undone: ids.length, left: 0, error: null });
  });

  it('waits as long as the server asks and goes on with an undo by itself', async () => {
    const { result, ids, taken, undoing } = await startLimitedUndo();
    expect(taken).toHaveLength(20);
    expect(result.current.notice).toEqual({ kind: 'undoing', undone: 4000, total: 5000, error: null });
    expect(result.current.busy).toBe(true);
    expect(asksBeforeLeaving()).toBe(true);
    const calls = fetchMock.mock.calls.length;
    await act(() => jest.advanceTimersByTimeAsync(59_000));
    expect(fetchMock).toHaveBeenCalledTimes(calls);
    await act(async () => {
      await jest.advanceTimersByTimeAsync(1000);
      await undoing;
    });
    expect(taken.toReversed().flat()).toEqual(ids);
    expect(result.current.notice).toEqual({ kind: 'undone', undone: 5000, left: 0, error: null });
    expect(asksBeforeLeaving()).toBe(false);
    expect(result.current.busy).toBe(false);
  });

  it('gives up after a wait on another error, saying how many were undone and offering the rest', async () => {
    const { result, undoing } = await startLimitedUndo();
    fetchMock.mockRejectedValue(new Error('offline'));
    await act(async () => {
      await jest.advanceTimersByTimeAsync(60_000);
      await undoing;
    });
    expect(result.current.notice).toEqual({ kind: 'undone', undone: 4000, left: 0, error: 'offline' });
    expect(result.current.canUndo).toBe(true);
  });

  it('sends nothing more once the person has left during the wait', async () => {
    const { unmount, undoing } = await startLimitedUndo();
    const calls = fetchMock.mock.calls.length;
    unmount();
    await undoing;
    expect(asksBeforeLeaving()).toBe(false);
    expect(jest.getTimerCount()).toBe(0);
    expect(fetchMock).toHaveBeenCalledTimes(calls);
  });

  it('sends an undo that takes exactly what the server allows in one request, and one byte more in two', async () => {
    const id = '550e8400-e29b-41d4-a716-446655440005';
    const undoOf = async (extra: number) => {
      const changes = Array.from({ length: 40 }, () => ({ fileId: id, range: 'AAEC', expected: 'x'.repeat(200_000), replacement: '' }));
      const rest = UNDO_ACCEPT_BODY_MAX_BYTES - Buffer.byteLength(JSON.stringify({ changes }), 'utf8') + extra;
      changes[0].replacement = 'y'.repeat(rest / 2);
      changes[1].replacement = 'y'.repeat(rest - Math.floor(rest / 2));
      expect(undoAcceptSuggestionsSchema.safeParse({ changes }).success).toBe(true);
      const landed = changes.map(({ fileId, range, expected, replacement }) => ({ id, fileId, range, text: expected, replaced: replacement }));
      fetchMock.mockReset();
      fetchMock.mockResolvedValueOnce(answer({ accepted: landed, acceptedFiles: [], outdated: [], skipped: [] }));
      fetchMock.mockResolvedValue(answer({ undone: 1, left: [] }));
      const result = start();
      await act(() => result.current.accept(seen('s1')));
      await act(() => result.current.undo());
      return fetchMock.mock.calls.length - 1;
    };
    expect(await undoOf(0)).toBe(1);
    expect(await undoOf(1)).toBe(2);
  });

  it.each([
    ['is refused', () => fetchMock.mockResolvedValueOnce({ ok: false, status: 409, json: async () => ({ error: { code: 'git_operation_in_progress', message: 'Git is busy.' } }) })],
    ['gets no answer', () => fetchMock.mockRejectedValueOnce(new Error('Git is busy.'))],
  ])('offers Undo again for what is left when an undo %s', async (_how, fail) => {
    const ids = Array.from({ length: 401 }, (_, index) => `s${index}`);
    for (const part of [ids.slice(0, 200), ids.slice(200, 400), ids.slice(400)]) {
      fetchMock.mockResolvedValueOnce(answer({ ...accepted('a'), accepted: part.flatMap((id) => accepted(id).accepted) }));
    }
    fetchMock.mockResolvedValueOnce(answer({ undone: 1, left: [] }));
    fail();
    fetchMock.mockResolvedValue(answer({ undone: 200, left: [] }));
    const result = start();
    await act(() => result.current.accept(seen(...ids)));
    await act(() => result.current.undo());
    expect(result.current.notice).toEqual({ kind: 'undone', undone: 1, left: 0, error: 'Git is busy.' });
    expect(result.current.canUndo).toBe(true);
    await act(() => result.current.undo());
    expect(bodyOf(5)).toMatchObject({ changes: { length: 200, 0: { range: 's200' } } });
    expect(bodyOf(6)).toMatchObject({ changes: { length: 200, 0: { range: 's0' } } });
    expect(result.current.notice).toEqual({ kind: 'undone', undone: 400, left: 0, error: null });
    expect(result.current.canUndo).toBe(false);
  });

  it('says what went wrong on an HTTP error, keeping what was applied before it', async () => {
    fetchMock
      .mockResolvedValueOnce(answer(ACCEPTED))
      .mockResolvedValueOnce({ ok: false, status: 409, json: async () => ({ error: { code: 'git_operation_in_progress', message: 'Git is busy.' } }) });
    const result = start();
    await act(() => result.current.accept(seen(...Array.from({ length: 201 }, (_, index) => `s${index}`))));
    expect(result.current.notice).toMatchObject({ applied: 1, error: 'Git is busy.' });
    expect(result.current.canUndo).toBe(true);
    expect(result.current.busy).toBe(false);
    expect(onDecided).toHaveBeenCalled();
  });

  it('says what went wrong when the network fails, and can be tried again', async () => {
    fetchMock.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(answer(ACCEPTED));
    const result = start();
    await act(() => result.current.accept(seen('s1')));
    expect(result.current.notice).toMatchObject({ applied: 0, error: 'offline' });
    await act(() => result.current.accept(seen('s1')));
    expect(result.current.notice).toMatchObject({ applied: 1, error: null });
  });

  it('takes a second press while one is on its way as the same decision', async () => {
    let finish: (value: Partial<Response>) => void = unset;
    fetchMock.mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));
    const result = start();
    let first: Promise<void> = Promise.resolve();
    act(() => {
      first = result.current.accept(seen('s1'));
    });
    expect(result.current.busy).toBe(true);
    await act(() => result.current.accept(seen('s1')));
    await act(async () => {
      finish(answer(ACCEPTED));
      await first;
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(result.current.busy).toBe(false);
  });

  it('gives up the offer when the notice is closed', async () => {
    fetchMock.mockResolvedValue(answer(ACCEPTED));
    const result = start();
    await act(() => result.current.accept(seen('s1')));
    act(() => result.current.dismiss());
    expect([result.current.notice, result.current.canUndo]).toEqual([null, false]);
  });
});

describe('rejecting', () => {
  it('sends the versions shown and the reason, without blanks around it', async () => {
    fetchMock.mockResolvedValue(answer({ rejected: ['s1'], skipped: [] }));
    const result = start();
    await act(() => result.current.reject(seen('s1'), ' Too short. '));
    expect(fetchMock.mock.calls[0]?.[0]).toContain('/projects/p1/suggestions/reject');
    expect(bodyOf(0)).toEqual({ items: seen('s1'), reason: 'Too short.' });
    expect(result.current.notice).toEqual({ kind: 'rejected', rejected: 1, skipped: 0, error: null });
    await act(() => result.current.reject(seen('s1'), '  '));
    expect(bodyOf(1)).toEqual({ items: seen('s1') });
  });
});
