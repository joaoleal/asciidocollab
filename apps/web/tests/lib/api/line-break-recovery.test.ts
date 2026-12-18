// Tests for apps/web/src/lib/api/line-break-recovery.ts — each client calls the path the API registers
// for it (no `/api` prefix: those routes are served at `/projects/...`) with the right method and body.
import {
  getLineBreakRecovery,
  listLineBreakRecoveries,
  markLineBreakRecoveryReviewed,
  restoreLineBreakText,
} from '@/lib/api/line-break-recovery';
import { ApiError, API_BASE_URL } from '@/lib/api/transport';

const PROJECT = '550e8400-e29b-41d4-a716-446655440001';
const FILE = '550e8400-e29b-41d4-a716-446655440002';

const mockFetch = jest.fn();
globalThis.fetch = mockFetch;

beforeEach(() => {
  mockFetch.mockReset();
});

/** Resolves the mock fetch once with an ok JSON body. */
function mockOk(body: unknown): void {
  mockFetch.mockResolvedValueOnce({ ok: true, status: 200, json: () => Promise.resolve(body) });
}

/** The URL and options of the single request the client made. */
function lastCall(): { url: unknown; init: RequestInit } {
  const [url, init]: [unknown, RequestInit] = mockFetch.mock.calls[0];
  return { url, init };
}

describe('line-break recovery client', () => {
  it('lists the files still to look at from the project route the API serves', async () => {
    mockOk({ data: [{ fileNodeId: FILE, path: 'a.adoc' }] });

    const listed = await listLineBreakRecoveries(PROJECT);

    expect(lastCall().url).toBe(`${API_BASE_URL}/projects/${PROJECT}/line-break-recoveries`);
    expect(listed).toEqual([{ fileNodeId: FILE, path: 'a.adoc' }]);
  });

  it("reads one file's kept copy from the file route the API serves", async () => {
    mockOk({ data: { fileNodeId: FILE } });

    const recovery = await getLineBreakRecovery(PROJECT, FILE);

    expect(lastCall().url).toBe(`${API_BASE_URL}/projects/${PROJECT}/files/${FILE}/line-break-recovery`);
    expect(recovery).toEqual({ fileNodeId: FILE });
  });

  it('posts the chosen text to the restore route', async () => {
    mockOk({ ok: true });

    await restoreLineBreakText(PROJECT, FILE, { text: 'a\r\nb', shownCurrent: 'ab' });

    const { url, init } = lastCall();
    expect(url).toBe(`${API_BASE_URL}/projects/${PROJECT}/files/${FILE}/line-break-recovery/restore`);
    expect(init.method).toBe('POST');
    expect(init.body).toBe(JSON.stringify({ text: 'a\r\nb', shownCurrent: 'ab' }));
  });

  it('posts to the reviewed route', async () => {
    mockOk({ ok: true });

    await markLineBreakRecoveryReviewed(PROJECT, FILE);

    const { url, init } = lastCall();
    expect(url).toBe(`${API_BASE_URL}/projects/${PROJECT}/files/${FILE}/line-break-recovery/reviewed`);
    expect(init.method).toBe('POST');
  });

  it('surfaces a refusal as an ApiError with its status', async () => {
    mockFetch.mockResolvedValueOnce({ ok: false, status: 404, json: () => Promise.resolve({ error: { code: 'NOT_FOUND' } }) });

    await expect(listLineBreakRecoveries(PROJECT)).rejects.toMatchObject({ status: 404 });
    mockFetch.mockResolvedValueOnce({ ok: false, status: 404, json: () => Promise.resolve({}) });
    await expect(listLineBreakRecoveries(PROJECT)).rejects.toBeInstanceOf(ApiError);
  });
});
