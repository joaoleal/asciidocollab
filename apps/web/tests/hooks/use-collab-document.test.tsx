import { renderHook, act } from '@testing-library/react';
import * as Y from 'yjs';
import {
  useCollabDocument,
  type CollabProvider,
  type CreateCollabProvider,
} from '@/hooks/use-collab-document';
import { COLLAB_DOCUMENT_FORMAT, COLLAB_DOCUMENT_FORMAT_PARAMETER, COLLAB_REFUSED_OUTDATED_CLIENT } from '@asciidocollab/shared';
import { COLLAB_SYNC_TIMEOUT_MS } from '@/lib/editor-config';

// Mock the real provider so the default factory (used when no `createProvider` is
// injected) can be constructed without opening a WebSocket. This exercises
// `defaultCreateProvider` and the `options.createProvider ?? defaultCreateProvider`
// fallback in the hook.
const hocuspocusConstructor = jest.fn();
jest.mock('@hocuspocus/provider', () => ({
  HocuspocusProvider: class {
    awareness = { setLocalState: jest.fn(), setLocalStateField: jest.fn() };
    configuration = { websocketProvider: { send: jest.fn(), webSocket: null } };
    unsyncedChanges = 0;
    on = jest.fn();
    off = jest.fn();
    destroy = jest.fn();
    constructor(arguments_: unknown) {
      hocuspocusConstructor(arguments_);
    }
  },
}));

/** A minimal driveable fake of HocuspocusProvider for the hook's event contract. */
class FakeProvider implements CollabProvider {
  awareness = { setLocalState: jest.fn(), setLocalStateField: jest.fn() } as unknown as CollabProvider['awareness'];
  destroy = jest.fn();
  askAgain = jest.fn();
  unsyncedChanges = 0;
  document: Y.Doc;
  name: string;
  url: string;
  private handlers: Record<string, Array<(payload?: unknown) => void>> = {};

  constructor(arguments_: { url: string; name: string; document: Y.Doc }) {
    this.url = arguments_.url;
    this.name = arguments_.name;
    this.document = arguments_.document;
  }

  on(event: string, handler: (payload?: unknown) => void): void {
    (this.handlers[event] ??= []).push(handler);
  }

  off(event: string, handler: (payload?: unknown) => void): void {
    this.handlers[event] = (this.handlers[event] ?? []).filter((h) => h !== handler);
  }

  emit(event: string, payload?: unknown): void {
    for (const handler of this.handlers[event] ?? []) handler(payload);
  }

  /** Reports a new count of unacknowledged changes, the way the real provider does. */
  count(unsyncedChanges: number): void {
    this.unsyncedChanges = unsyncedChanges;
    this.emit('unsyncedChanges', { number: unsyncedChanges });
  }

  /** Opens the connection: the handshake itself counts as one change until it is acknowledged. */
  open(): void {
    this.emit('open');
    this.count(1);
  }

  /** Completes the handshake, which also delivers everything that had not been sent. */
  sync(): void {
    this.emit('synced', { state: true });
    this.count(0);
  }

  drop(): void {
    this.emit('status', { status: 'disconnected' });
  }
}

function setup(enabled = true) {
  let provider: FakeProvider | undefined;
  const createProvider: CreateCollabProvider = (arguments_) => {
    provider = new FakeProvider(arguments_);
    return provider;
  };
  const initialProperties: { projectId: string; yjsStateId: string; enabled: boolean; retrySignal?: string | null } = {
    projectId: 'p1', yjsStateId: 'y1', enabled,
  };
  const view = renderHook(
    (props: typeof initialProperties) =>
      useCollabDocument({ ...props, createProvider }),
    { initialProps: initialProperties },
  );
  return { view, getProvider: () => provider as FakeProvider };
}

beforeEach(() => jest.useFakeTimers());
afterEach(() => jest.useRealTimers());

describe('useCollabDocument', () => {
  test('starts in "connecting" and transitions to "synced" on sync', () => {
    const { view, getProvider } = setup();
    expect(view.result.current.connectionState).toBe('connecting');

    act(() => getProvider().emit('synced', { state: true }));
    expect(view.result.current.connectionState).toBe('synced');
  });

  test('builds the room name as `${projectId}/${yjsStateId}`', () => {
    const { getProvider } = setup();
    expect(getProvider().name).toBe('p1/y1');
  });

  test('goes to "reconnecting" when the connection drops after syncing', () => {
    const { view, getProvider } = setup();
    act(() => getProvider().emit('synced', { state: true }));
    act(() => getProvider().emit('status', { status: 'disconnected' }));
    expect(view.result.current.connectionState).toBe('reconnecting');
  });

  test('goes "offline" when never synced within the timeout', () => {
    const { view } = setup();
    act(() => {
      jest.advanceTimersByTime(COLLAB_SYNC_TIMEOUT_MS + 1);
    });
    expect(view.result.current.connectionState).toBe('offline');
  });

  test('staying offline is not overridden once timed out', () => {
    const { view } = setup();
    act(() => {
      jest.advanceTimersByTime(COLLAB_SYNC_TIMEOUT_MS + 1);
    });
    expect(view.result.current.connectionState).toBe('offline');
  });

  test('tears down provider + Y.Doc and clears awareness on unmount', () => {
    const { view, getProvider } = setup();
    const provider = getProvider();
    const doc = view.result.current.doc as Y.Doc;
    const docDestroy = jest.spyOn(doc, 'destroy');

    view.unmount();

    expect(provider.awareness?.setLocalState).toHaveBeenCalledWith(null);
    expect(provider.destroy).toHaveBeenCalled();
    expect(docDestroy).toHaveBeenCalled();
  });

  test('recreates the provider and tears down the old one when the file switches', () => {
    const { view, getProvider } = setup();
    const first = getProvider();

    act(() => {
      view.rerender({ projectId: 'p1', yjsStateId: 'y2', enabled: true });
    });

    expect(first.destroy).toHaveBeenCalled();
    expect(getProvider().name).toBe('p1/y2');
  });

  test('does not create a provider when disabled', () => {
    const { view, getProvider } = setup(false);
    expect(getProvider()).toBeUndefined();
    expect(view.result.current.doc).toBeNull();
  });

  // readSyncedState returns true when the event fires with no payload — covers the fallback `return true`
  test('transitions to "synced" when the synced event fires with no payload', () => {
    const { view, getProvider } = setup();
    act(() => getProvider().emit('synced')); // no payload
    expect(view.result.current.connectionState).toBe('synced');
  });

  // readStatus returns undefined on a payload with no "status" key — handleStatus becomes a no-op
  test('ignores a status event whose payload carries no recognized status field', () => {
    const { view, getProvider } = setup();
    act(() => getProvider().emit('status', {})); // no 'status' key
    expect(view.result.current.connectionState).toBe('connecting');
    act(() => getProvider().emit('status', 'unexpected-string')); // not an object
    expect(view.result.current.connectionState).toBe('connecting');
  });

  // handleStatus else-if (status === 'connecting') — stays 'offline' once timed out
  test('stays "offline" when a connecting status event fires after the sync timeout', () => {
    const { view, getProvider } = setup();
    act(() => { jest.advanceTimersByTime(COLLAB_SYNC_TIMEOUT_MS + 1); });
    expect(view.result.current.connectionState).toBe('offline');
    act(() => getProvider().emit('status', { status: 'connecting' }));
    expect(view.result.current.connectionState).toBe('offline');
  });

  // handleStatus else-if (status === 'connecting') — stays 'reconnecting' when already reconnecting after sync
  test('stays "reconnecting" when a connecting status event fires while reconnecting', () => {
    const { view, getProvider } = setup();
    act(() => getProvider().emit('synced', { state: true }));
    act(() => getProvider().emit('status', { status: 'disconnected' }));
    expect(view.result.current.connectionState).toBe('reconnecting');
    act(() => getProvider().emit('status', { status: 'connecting' }));
    expect(view.result.current.connectionState).toBe('reconnecting');
  });

  test('publishes the local user presence identity on the awareness "user" field', () => {
    let provider: FakeProvider | undefined;
    const createProvider: CreateCollabProvider = (arguments_) => {
      provider = new FakeProvider(arguments_);
      return provider;
    };
    renderHook(() =>
      useCollabDocument({
        projectId: 'p1',
        yjsStateId: 'y1',
        enabled: true,
        user: { userId: 'u-1', name: 'Ada' },
        createProvider,
      }),
    );

    const setField = (provider as FakeProvider).awareness?.setLocalStateField as jest.Mock;
    expect(setField).toHaveBeenCalledWith(
      'user',
      expect.objectContaining({ userId: 'u-1', name: 'Ada', color: expect.any(String), colorLight: expect.any(String) }),
    );
  });

  // defaultCreateProvider fallback (line 78) + the `?? defaultCreateProvider` branch
  // (lines 110/111): rendering with no injected factory uses the mocked HocuspocusProvider.
  test('falls back to the default HocuspocusProvider factory when none is injected', () => {
    renderHook(() => useCollabDocument({ projectId: 'p1', yjsStateId: 'y1', enabled: true }));
    expect(hocuspocusConstructor).toHaveBeenCalledWith(expect.objectContaining({ name: 'p1/y1' }));
  });

  test('tells the server which document format the page edits in', () => {
    renderHook(() => useCollabDocument({ projectId: 'p1', yjsStateId: 'y1', enabled: true }));
    const [{ url }] = hocuspocusConstructor.mock.lastCall;
    expect(new URL(url).searchParams.get(COLLAB_DOCUMENT_FORMAT_PARAMETER)).toBe(COLLAB_DOCUMENT_FORMAT);
  });

  // readStatus line 83 `: undefined` path — payload has a non-string `status` key.
  test('ignores a status event whose status field is present but not a string', () => {
    const { view, getProvider } = setup();
    act(() => getProvider().emit('status', { status: 42 }));
    expect(view.result.current.connectionState).toBe('connecting');
  });

  // handleSynced early return (line 146) — synced fires with `state: false`, so state stays 'connecting'.
  test('does not transition to "synced" when synced fires with state:false', () => {
    const { view, getProvider } = setup();
    act(() => getProvider().emit('synced', { state: false }));
    expect(view.result.current.connectionState).toBe('connecting');
  });

  // handleStatus `if (hasSynced)` false path (line 155) — disconnected before ever syncing is a no-op.
  test('ignores a disconnected status event that arrives before the first sync', () => {
    const { view, getProvider } = setup();
    act(() => getProvider().emit('status', { status: 'disconnected' }));
    expect(view.result.current.connectionState).toBe('connecting');
  });

  // handleStatus ternary `: 'connecting'` path (line 158) — connecting status while in plain 'connecting'.
  test('stays "connecting" when a connecting status event fires before any sync', () => {
    const { view, getProvider } = setup();
    act(() => getProvider().emit('status', { status: 'connecting' }));
    expect(view.result.current.connectionState).toBe('connecting');
  });

  // offlineTimer `if (!hasSynced)` false path (line 167) — timer firing after a sync must not force offline.
  test('does not go offline when the sync timeout elapses after syncing', () => {
    const { view, getProvider } = setup();
    act(() => getProvider().emit('synced', { state: true }));
    expect(view.result.current.connectionState).toBe('synced');
    act(() => {
      jest.advanceTimersByTime(COLLAB_SYNC_TIMEOUT_MS + 1);
    });
    expect(view.result.current.connectionState).toBe('synced');
  });

  // Awareness optional-chaining short-circuit on set (line 142) and cleanup (line 174):
  // a provider whose awareness is null exercises both `?.` no-op paths without throwing.
  test('handles a provider with null awareness on set and teardown', () => {
    let provider: FakeProvider | undefined;
    const createProvider: CreateCollabProvider = (arguments_) => {
      provider = new FakeProvider(arguments_);
      provider.awareness = null;
      return provider;
    };
    const view = renderHook(() =>
      useCollabDocument({
        projectId: 'p1',
        yjsStateId: 'y1',
        enabled: true,
        user: { userId: 'u-1', name: 'Ada' },
        createProvider,
      }),
    );
    expect(view.result.current.awareness).toBeNull();
    expect(() => view.unmount()).not.toThrow();
    expect((provider as FakeProvider).destroy).toHaveBeenCalled();
  });
});

function refuseForGit(provider: FakeProvider): void {
  provider.emit('authenticationFailed', { reason: 'git_operation_in_progress' });
}

describe('useCollabDocument — an editing session the server turns away', () => {
  test('says that git is the reason, without waiting for the sync timeout', () => {
    const { view, getProvider } = setup();
    act(() => refuseForGit(getProvider()));
    expect(view.result.current.connectionState).toBe('refused');
    expect(view.result.current.refusal).toBe('git-operation');
    expect(view.result.current.hasSynced).toBe(false);
    act(() => { jest.advanceTimersByTime(COLLAB_SYNC_TIMEOUT_MS + 1); });
    expect(view.result.current.connectionState).toBe('refused');
  });

  test.each([{ reason: 'Policy Violation' }, {}, undefined])('names no cause for any other refusal (%j)', (payload) => {
    const { view, getProvider } = setup();
    act(() => getProvider().emit('authenticationFailed', payload));
    expect(view.result.current.connectionState).toBe('refused');
    expect(view.result.current.refusal).toBe('not-accepted');
  });

  test('a page older than the server stays refused, asks no more, and does not go offline', () => {
    const { view, getProvider } = setup();
    act(() => getProvider().emit('authenticationFailed', { reason: COLLAB_REFUSED_OUTDATED_CLIENT }));
    expect(view.result.current.connectionState).toBe('refused');
    expect(view.result.current.refusal).toBe('outdated');
    act(() => getProvider().drop());
    act(() => getProvider().emit('authenticationFailed', { reason: 'Policy Violation' }));
    act(() => { jest.advanceTimersByTime(COLLAB_SYNC_TIMEOUT_MS + 60_000); });
    expect(getProvider().askAgain).not.toHaveBeenCalled();
    expect(view.result.current.connectionState).toBe('refused');
    expect(view.result.current.refusal).toBe('outdated');
  });

  test('asks again by itself until it is let in', () => {
    const { view, getProvider } = setup();
    act(() => refuseForGit(getProvider()));
    act(() => { jest.advanceTimersByTime(2000); });
    expect(getProvider().askAgain).toHaveBeenCalledTimes(1);
    act(() => refuseForGit(getProvider()));
    act(() => { jest.advanceTimersByTime(5000); });
    expect(getProvider().askAgain).toHaveBeenCalledTimes(2);
    expect(view.result.current.connectionState).toBe('refused');

    act(() => getProvider().emit('synced', { state: true }));
    expect(view.result.current.connectionState).toBe('synced');
    expect(view.result.current.refusal).toBeNull();
    act(() => { jest.advanceTimersByTime(60_000); });
    expect(getProvider().askAgain).toHaveBeenCalledTimes(2);
  });

  test('asks at once when the git operation moves on', () => {
    const { view, getProvider } = setup();
    act(() => { view.rerender({ projectId: 'p1', yjsStateId: 'y1', enabled: true, retrySignal: 'op:RUNNING' }); });
    expect(getProvider().askAgain).not.toHaveBeenCalled();
    act(() => refuseForGit(getProvider()));
    act(() => { view.rerender({ projectId: 'p1', yjsStateId: 'y1', enabled: true, retrySignal: null }); });
    expect(getProvider().askAgain).toHaveBeenCalledTimes(1);
  });

  test('leaves asking to the reconnect while the connection itself is down', () => {
    const { view, getProvider } = setup();
    act(() => refuseForGit(getProvider()));
    act(() => getProvider().emit('status', { status: 'disconnected' }));
    act(() => { jest.advanceTimersByTime(COLLAB_SYNC_TIMEOUT_MS + 1); });
    expect(getProvider().askAgain).not.toHaveBeenCalled();
    expect(view.result.current.connectionState).toBe('offline');
  });

  test('keeps the document of a session that had synced before it was turned away', () => {
    const { view, getProvider } = setup();
    act(() => getProvider().emit('synced', { state: true }));
    const { doc } = view.result.current;
    act(() => getProvider().emit('status', { status: 'disconnected' }));
    act(() => refuseForGit(getProvider()));
    expect(view.result.current).toMatchObject({ connectionState: 'refused', hasSynced: true, doc });
  });

  test('a lost connection that does not come back counts as offline', () => {
    const { view, getProvider } = setup();
    act(() => getProvider().emit('synced', { state: true }));
    act(() => getProvider().emit('status', { status: 'disconnected' }));
    act(() => { jest.advanceTimersByTime(COLLAB_SYNC_TIMEOUT_MS / 2); });
    expect(view.result.current.connectionState).toBe('reconnecting');
    act(() => getProvider().emit('status', { status: 'disconnected' }));
    act(() => { jest.advanceTimersByTime(COLLAB_SYNC_TIMEOUT_MS / 2 + 1); });
    expect(view.result.current).toMatchObject({ connectionState: 'offline', hasSynced: true });
    act(() => getProvider().emit('synced', { state: true }));
    expect(view.result.current.connectionState).toBe('synced');
  });

  test('stops asking once the file is closed', () => {
    const { view, getProvider } = setup();
    act(() => refuseForGit(getProvider()));
    view.unmount();
    act(() => { jest.advanceTimersByTime(60_000); });
    expect(getProvider().askAgain).not.toHaveBeenCalled();
  });
});

function leavingIsStopped(): boolean {
  const event = new Event('beforeunload', { cancelable: true });
  globalThis.dispatchEvent(event);
  return event.defaultPrevented;
}

describe('useCollabDocument — text the server has not acknowledged', () => {
  const FILE_A = { projectId: 'p1', yjsStateId: 'y1', enabled: true };
  const FILE_B = { projectId: 'p1', yjsStateId: 'y2', enabled: true };

  /** Opens file A, types without a connection and switches to file B. */
  function switchAwayWithUnsentText() {
    const { view, getProvider } = setup();
    const held = getProvider();
    act(() => { held.open(); held.sync(); held.drop(); });
    held.document.getText('codemirror').insert(0, 'typed offline');
    act(() => held.count(1));
    act(() => view.rerender(FILE_B));
    return { view, getProvider, held };
  }

  test('survives a file switch, and is let go of once the server has it', () => {
    const { held } = switchAwayWithUnsentText();
    expect(held.destroy).not.toHaveBeenCalled();
    act(() => { held.open(); });
    expect(held.destroy).not.toHaveBeenCalled();
    act(() => held.sync());
    expect(held.destroy).toHaveBeenCalledTimes(1);
  });

  test('is not shown to others as an open file while it waits', () => {
    const { held } = switchAwayWithUnsentText();
    expect(held.awareness?.setLocalState).toHaveBeenLastCalledWith(null);
    act(() => { held.open(); held.sync(); });
  });

  test('is what the file shows when it is opened again, never a second copy', () => {
    const { view, getProvider, held } = switchAwayWithUnsentText();
    act(() => view.rerender(FILE_A));
    expect(view.result.current.doc).toBe(held.document);
    expect(view.result.current.hasSynced).toBe(true);
    expect(getProvider().name).toBe('p1/y2');
    expect(held.awareness?.setLocalState).toHaveBeenLastCalledWith({});

    // Open again, it is an ordinary file: acknowledging its text does not close it.
    act(() => { held.open(); held.sync(); });
    expect(held.destroy).not.toHaveBeenCalled();
    expect(view.result.current.connectionState).toBe('synced');
    view.unmount();
    expect(held.destroy).toHaveBeenCalledTimes(1);
  });

  test('survives leaving the project as well', () => {
    const { view, getProvider } = setup();
    const held = getProvider();
    act(() => { held.open(); held.sync(); held.count(1); });
    view.unmount();
    expect(held.destroy).not.toHaveBeenCalled();
    act(() => held.count(0));
    expect(held.destroy).toHaveBeenCalledTimes(1);
  });

  test('a handshake without typing is nothing to wait for', () => {
    const { view, getProvider } = setup();
    const first = getProvider();
    act(() => { first.open(); first.sync(); first.drop(); first.open(); });
    expect(leavingIsStopped()).toBe(false);
    act(() => view.rerender(FILE_B));
    expect(first.destroy).toHaveBeenCalledTimes(1);
  });

  test('closing the page is stopped only while something is unsent, in any file', () => {
    const { view, getProvider } = setup();
    const first = getProvider();
    act(() => { first.open(); first.sync(); });
    expect(leavingIsStopped()).toBe(false);
    act(() => first.count(1));
    expect(leavingIsStopped()).toBe(true);
    act(() => { first.drop(); view.rerender(FILE_B); });
    expect(leavingIsStopped()).toBe(true);
    act(() => { first.open(); });
    expect(leavingIsStopped()).toBe(true);
    act(() => first.sync());
    expect(leavingIsStopped()).toBe(false);
  });

  test('goes on asking for a refused session while it waits, and keeps the text', () => {
    const { view, held } = switchAwayWithUnsentText();
    act(() => { held.open(); refuseForGit(held); });
    act(() => { jest.advanceTimersByTime(2000); });
    expect(held.askAgain).toHaveBeenCalledTimes(1);
    act(() => refuseForGit(held));
    act(() => view.rerender(FILE_A));
    expect(view.result.current).toMatchObject({ connectionState: 'refused', hasSynced: true, doc: held.document });
    act(() => { held.open(); held.sync(); });
  });
});
