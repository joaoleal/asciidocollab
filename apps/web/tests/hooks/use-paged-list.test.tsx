import { act, renderHook, waitFor } from '@testing-library/react';
import { usePagedList, type ListPage } from '@/hooks/use-paged-list';

type Reader = (cursor: string | null) => Promise<ListPage<string>>;

/**
 * A page answer the test settles when it chooses.
 *
 * @returns The pending page and the functions that settle it.
 */
function later(): { page: Promise<ListPage<string>>; settle: (page: ListPage<string>) => void; fail: (reason: unknown) => void } {
  const { promise, resolve, reject } = Promise.withResolvers<ListPage<string>>();
  return { page: promise, settle: resolve, fail: reject };
}

/** Reads a list of two rows, one per page. */
const twoPages: Reader = async (cursor) =>
  cursor === null ? { data: ['a'], total: 2, nextCursor: 'a' } : { data: ['b'], total: 2, nextCursor: null };

/** Fails as a network failure does. */
const offline: Reader = async () => {
  throw new Error('offline');
};

/** Says what failed, as a component would. */
function sentenceFor(error: unknown): string {
  return error instanceof Error ? `failed: ${error.message}` : 'failed';
}

describe('usePagedList', () => {
  it('shows the first page, then appends the next one', async () => {
    const { result } = renderHook(() => usePagedList(twoPages, sentenceFor));
    await waitFor(() => expect(result.current.items).toEqual(['a']));
    expect(result.current.hasMore).toBe(true);
    act(() => result.current.showMore());
    await waitFor(() => expect(result.current.items).toEqual(['a', 'b']));
    expect(result.current.hasMore).toBe(false);
    expect(result.current.loading).toBe(false);
  });

  it('ignores a further page asked for once the list belongs to another search', async () => {
    const calls: Array<string | null> = [];
    const first: Reader = async (cursor) => {
      calls.push(cursor);
      return { data: ['a'], total: 2, nextCursor: 'a' };
    };
    const second: Reader = async (cursor) => {
      calls.push(cursor);
      return { data: ['x'], total: 1, nextCursor: null };
    };
    const { result, rerender } = renderHook(({ read }) => usePagedList(read, sentenceFor), { initialProps: { read: first } });
    await waitFor(() => expect(result.current.hasMore).toBe(true));
    const staleShowMore = result.current.showMore;
    rerender({ read: second });
    await waitFor(() => expect(result.current.items).toEqual(['x']));
    act(() => staleShowMore());
    expect(calls).toEqual([null, null]);
    expect(result.current.items).toEqual(['x']);
  });

  it('shows only the failure of the latest request', async () => {
    const stale = later();
    const failing: Reader = async () => stale.page;
    const { result, rerender } = renderHook(({ read }) => usePagedList(read, sentenceFor), { initialProps: { read: failing } });
    rerender({ read: offline });
    await waitFor(() => expect(result.current.error).toBe('failed: offline'));
    await act(async () => stale.fail(new Error('late')));
    expect(result.current.error).toBe('failed: offline');
    expect(result.current.loading).toBe(false);
  });

  it('reloads from the first page, dropping a page still due, and changes rows in place', async () => {
    const more = later();
    let firstPage = ['a'];
    const read: Reader = async (cursor) => (cursor === null ? { data: firstPage, total: 2, nextCursor: 'a' } : more.page);
    const { result } = renderHook(() => usePagedList(read, sentenceFor));
    await waitFor(() => expect(result.current.items).toEqual(['a']));
    act(() => result.current.showMore());
    firstPage = ['a2'];
    await act(async () => result.current.reload());
    await act(async () => more.settle({ data: ['b'], total: 2, nextCursor: null }));
    expect(result.current.items).toEqual(['a2']);
    act(() => result.current.update((items) => items.map((item) => item.toUpperCase())));
    expect(result.current.items).toEqual(['A2']);
  });
});
