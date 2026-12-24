import { isProjectDeleted } from '@/lib/collab/deleted-project';

const mockFetch = jest.fn();
globalThis.fetch = mockFetch;

const API_SAYS_GONE = { error: { code: 'NOT_FOUND', message: 'Project not found' } };

describe('asking whether a project is deleted', () => {
  beforeEach(() => { mockFetch.mockReset(); });

  test('believes the API when it does not know the project', async () => {
    mockFetch.mockResolvedValue(Response.json(API_SAYS_GONE, { status: 404 }));
    expect(await isProjectDeleted('p')).toBe(true);
  });

  test.each([
    ['a proxy answers 404 with a page', () => new Response('<h1>404 page not found</h1>', { status: 404 })],
    ['a proxy answers 404 with nothing', () => new Response(null, { status: 404 })],
    ['a server without the route answers 404', () => Response.json({ statusCode: 404, error: 'Not Found', message: 'Route not found' }, { status: 404 })],
    ['the user is no member', () => Response.json({ error: { code: 'FORBIDDEN', message: 'No' } }, { status: 403 })],
    ['the project is there', () => Response.json({ data: {} })],
  ])('does not claim it when %s', async (_name, answer) => {
    mockFetch.mockResolvedValue(answer());
    expect(await isProjectDeleted('p')).toBe(false);
  });

  test('does not claim it when nothing answers', async () => {
    mockFetch.mockRejectedValue(new TypeError('Failed to fetch'));
    expect(await isProjectDeleted('p')).toBe(false);
  });
});
