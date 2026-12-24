/** A stream the worker opened, driven by the test in place of the network. */
class FakeEventSource extends EventTarget {
  static readonly CLOSED = 2;
  static opened: FakeEventSource[] = [];
  readyState = 1;

  constructor(readonly url: string, readonly options?: EventSourceInit) {
    super();
    FakeEventSource.opened.push(this);
  }

  close(): void {
    this.readyState = FakeEventSource.CLOSED;
  }
}

/** The scope a SharedWorker script runs in. */
class FakeSharedWorkerGlobalScope extends EventTarget {}

/** One tab's end of the connection to the worker, recording what the worker posts to it. */
class FakePort extends EventTarget {
  readonly received: unknown[] = [];

  postMessage(message: unknown): void {
    this.received.push(message);
  }

  start(): void {
    // Nothing is queued before the worker listens.
  }

  /** Sends the worker a message from the tab. */
  send(data: unknown): void {
    this.dispatchEvent(new MessageEvent('message', { data }));
  }
}

const API = 'http://api.test';
const previous = new Map<string, PropertyDescriptor | undefined>();
let scope: FakeSharedWorkerGlobalScope;

/** Connects one more tab to the worker. */
function connectTab(): FakePort {
  const port = new FakePort();
  const connect = new MessageEvent('connect');
  Object.defineProperty(connect, 'ports', { value: [port] });
  scope.dispatchEvent(connect);
  return port;
}

/** Gives a global for one test, remembering what it replaces. */
function provide(name: string, value: unknown): void {
  previous.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
  Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
}

beforeEach(() => {
  jest.useFakeTimers();
  FakeEventSource.opened = [];
  scope = new FakeSharedWorkerGlobalScope();
  provide('EventSource', FakeEventSource);
  // The script asks whether the global object is a shared worker's scope, then listens on it.
  provide('SharedWorkerGlobalScope', { [Symbol.hasInstance]: () => true });
  provide('addEventListener', scope.addEventListener.bind(scope));
  jest.isolateModules(() => {
    jest.requireActual('@/workers/file-tree-events.worker');
  });
});

afterEach(() => {
  jest.useRealTimers();
  for (const [name, descriptor] of previous) {
    if (descriptor) Object.defineProperty(globalThis, name, descriptor);
    else Reflect.deleteProperty(globalThis, name);
  }
  previous.clear();
});

describe('the events worker, per project', () => {
  it('opens one stream for a project however many tabs listen, and closes it after the last leaves', () => {
    const [first, second] = [connectTab(), connectTab()];
    for (const tab of [first, second]) tab.send({ type: 'subscribe', projectId: 'p1', apiBase: API });
    expect(FakeEventSource.opened.map((source) => source.url)).toEqual([`${API}/projects/p1/events`]);
    const [source] = FakeEventSource.opened;
    source.dispatchEvent(new Event('open'));
    source.dispatchEvent(new MessageEvent('message', { data: '{"type":"tree-changed"}' }));
    source.dispatchEvent(new Event('error'));
    const received = [
      { type: 'sse-connected', projectId: 'p1' },
      { type: 'project-event', projectId: 'p1', event: { type: 'tree-changed' } },
      { type: 'reconnect', projectId: 'p1' },
    ];
    expect(first.received).toEqual(received);
    expect(second.received).toEqual(received);
    first.send({ type: 'unsubscribe', projectId: 'p1' });
    expect(source.readyState).toBe(1);
    second.send({ type: 'unsubscribe', projectId: 'p1' });
    expect(source.readyState).toBe(FakeEventSource.CLOSED);
  });
});

describe('the events worker, for the agents of every project', () => {
  const change = { projectId: 'p1', agents: { policyMode: 'SUGGEST_ONLY', activeUntil: [null] } };

  it('opens one signed-in stream for all tabs and hands each what it says', () => {
    const [first, second] = [connectTab(), connectTab()];
    for (const tab of [first, second]) tab.send({ type: 'subscribe-project-agents', apiBase: API });
    expect(FakeEventSource.opened).toHaveLength(1);
    const [source] = FakeEventSource.opened;
    expect(source.url).toBe(`${API}/auth/me/project-agent-events`);
    expect(source.options).toEqual({ withCredentials: true });
    source.dispatchEvent(new Event('open'));
    source.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(change) }));
    const received = [{ type: 'project-agents-connected' }, { type: 'project-agents-event', event: change }];
    expect(first.received).toEqual(received);
    expect(second.received).toEqual(received);
  });

  it('closes the stream when its last tab leaves or closes', () => {
    const [first, second] = [connectTab(), connectTab()];
    for (const tab of [first, second]) tab.send({ type: 'subscribe-project-agents', apiBase: API });
    const [source] = FakeEventSource.opened;
    first.send({ type: 'unsubscribe-project-agents' });
    expect(source.readyState).toBe(1);
    second.dispatchEvent(new Event('close'));
    expect(source.readyState).toBe(FakeEventSource.CLOSED);
  });

  it('opens the stream again some time after the server refused it, which the browser never does', () => {
    const tab = connectTab();
    tab.send({ type: 'subscribe-project-agents', apiBase: API });
    const [refused] = FakeEventSource.opened;
    refused.readyState = FakeEventSource.CLOSED;
    refused.dispatchEvent(new Event('error'));
    jest.advanceTimersByTime(29_000);
    expect(FakeEventSource.opened).toHaveLength(1);
    jest.advanceTimersByTime(1000);
    expect(FakeEventSource.opened).toHaveLength(2);
    FakeEventSource.opened[1].dispatchEvent(new Event('open'));
    expect(tab.received).toEqual([{ type: 'project-agents-connected' }]);
  });

  it('leaves a dropped connection to the browser, which retries by itself', () => {
    connectTab().send({ type: 'subscribe-project-agents', apiBase: API });
    const [dropped] = FakeEventSource.opened;
    dropped.readyState = 0;
    dropped.dispatchEvent(new Event('error'));
    jest.advanceTimersByTime(60_000);
    expect(FakeEventSource.opened).toHaveLength(1);
  });

  it('does not open a refused stream again once nobody listens', () => {
    const tab = connectTab();
    tab.send({ type: 'subscribe-project-agents', apiBase: API });
    const [refused] = FakeEventSource.opened;
    refused.readyState = FakeEventSource.CLOSED;
    refused.dispatchEvent(new Event('error'));
    tab.send({ type: 'unsubscribe-project-agents' });
    jest.advanceTimersByTime(60_000);
    expect(FakeEventSource.opened).toHaveLength(1);
  });
});
