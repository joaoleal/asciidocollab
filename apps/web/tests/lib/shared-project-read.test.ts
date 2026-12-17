import { SharedProjectRead } from '@/lib/shared-project-read';

const deferred = <T>() => Promise.withResolvers<T>();

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
const noListener = () => undefined;

describe('SharedProjectRead', () => {
  it('asks once for everybody who wants the same project, and tells them all', async () => {
    const answer = deferred<string>();
    const read = jest.fn(() => answer.promise);
    const shared = new SharedProjectRead(read);
    const first = jest.fn();
    const second = jest.fn();
    shared.subscribe('p1', first);
    shared.subscribe('p1', second);
    expect(shared.state('p1')).toEqual({ value: null, loading: true, failure: null });

    answer.resolve('config');
    await settle();

    expect(read).toHaveBeenCalledTimes(1);
    expect(shared.state('p1')).toEqual({ value: 'config', loading: false, failure: null });
    expect(first).toHaveBeenCalled();
    expect(second).toHaveBeenCalled();
    // Somebody arriving later uses what is there.
    shared.subscribe('p1', noListener);
    expect(read).toHaveBeenCalledTimes(1);
  });

  it('joins the request under way when a component is taken down and put up again at once', () => {
    const read = jest.fn(() => deferred<string>().promise);
    const shared = new SharedProjectRead(read);
    shared.subscribe('p1', noListener)();
    shared.subscribe('p1', noListener);
    expect(read).toHaveBeenCalledTimes(1);
  });

  it('reads afresh once nobody used it any more', async () => {
    const read = jest.fn().mockResolvedValueOnce('old').mockResolvedValueOnce('new');
    const shared = new SharedProjectRead<string>(read);
    const leave = shared.subscribe('p1', noListener);
    await settle();
    leave();
    shared.subscribe('p1', noListener);
    expect(shared.state('p1')).toMatchObject({ value: null, loading: true });
    await settle();
    expect(shared.state('p1').value).toBe('new');
  });

  it('forgets a request everybody left, however late it answers', async () => {
    const late = deferred<string>();
    const read = jest.fn().mockReturnValueOnce(late.promise).mockResolvedValueOnce('new');
    const shared = new SharedProjectRead<string>(read);
    shared.subscribe('p1', noListener)();
    await settle();
    shared.subscribe('p1', noListener);
    expect(read).toHaveBeenCalledTimes(2);
    await settle();
    late.resolve('old');
    await settle();
    expect(shared.state('p1').value).toBe('new');
  });

  it('reports a failure, and tries again for the next one who asks', async () => {
    const failure = new Error('refused');
    const read = jest.fn().mockRejectedValueOnce(failure).mockResolvedValueOnce('config');
    const shared = new SharedProjectRead<string>(read);
    shared.subscribe('p1', noListener);
    await settle();
    expect(shared.state('p1')).toEqual({ value: null, loading: false, failure });

    shared.subscribe('p1', noListener);
    await settle();
    expect(shared.state('p1')).toEqual({ value: 'config', loading: false, failure: null });
  });

  it('gives everybody a saved value, over an answer asked for before the save', async () => {
    const before = deferred<string>();
    const shared = new SharedProjectRead(() => before.promise);
    const listener = jest.fn();
    shared.subscribe('p1', listener);
    shared.adopt('p1', 'saved');
    expect(listener).toHaveBeenCalledTimes(1);
    before.resolve('from before');
    await settle();
    expect(shared.state('p1')).toEqual({ value: 'saved', loading: false, failure: null });
  });

  it('keeps projects apart, and asks nothing while there is no project', async () => {
    const read = jest.fn((projectId: string) => Promise.resolve(`config of ${projectId}`));
    const shared = new SharedProjectRead(read);
    shared.subscribe('p1', noListener);
    shared.subscribe('p2', noListener);
    shared.subscribe('', noListener);
    await settle();
    expect(read.mock.calls).toEqual([['p1'], ['p2']]);
    expect(shared.state('p2').value).toBe('config of p2');
    expect(shared.state('')).toEqual({ value: null, loading: false, failure: null });
  });
});
