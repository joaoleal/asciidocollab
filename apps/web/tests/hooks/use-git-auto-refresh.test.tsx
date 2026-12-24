import { act, renderHook } from '@testing-library/react';
import {
  GIT_REFRESH_FOCUS_DELAY_MS,
  GIT_REFRESH_MAX_WAIT_MS,
  GIT_REFRESH_MIN_FOCUS_INTERVAL_MS,
  GIT_REFRESH_SETTLE_MS,
  GIT_REFRESH_TREE_SETTLE_MS,
  useGitAutoRefresh,
} from '@/hooks/use-git-auto-refresh';
import type { ProjectEventHandlers } from '@/hooks/use-file-tree-events';
import type { ContentChangedEventDto, FileTreeEventDto } from '@asciidocollab/shared';

let capturedHandlers: ProjectEventHandlers | null = null;
let capturedProjectId: string | null = null;
jest.mock('@/hooks/use-file-tree-events', () => ({
  useFileTreeEvents: (projectId: string, handlers: ProjectEventHandlers) => {
    capturedProjectId = projectId;
    capturedHandlers = handlers;
  },
}));

jest.useFakeTimers();

const CONTENT_EVENT: ContentChangedEventDto = { type: 'content-changed', fileNodeId: 'file-1' };
const TREE_EVENT: FileTreeEventDto = {
  type: 'created',
  fileNodeId: 'file-2',
  nodeType: 'file',
  name: 'chapter.adoc',
  path: '/chapter.adoc',
  parentId: null,
};

/** Sets the document's visibility, then announces it the way a browser does on a tab switch. */
function setVisibility(state: DocumentVisibilityState): void {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state });
  document.dispatchEvent(new Event('visibilitychange'));
}

function contentChanged(): void {
  capturedHandlers?.onContentChanged?.(CONTENT_EVENT);
}

beforeEach(() => {
  capturedHandlers = null;
  capturedProjectId = null;
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' });
});

afterEach(() => {
  jest.clearAllTimers();
});

describe('useGitAutoRefresh — content changes', () => {
  test('subscribes to the project event stream of the given project', () => {
    renderHook(() => useGitAutoRefresh({ projectId: 'proj1', enabled: true, onRefresh: jest.fn() }));
    expect(capturedProjectId).toBe('proj1');
  });

  test('refreshes once shortly after an agent wrote files', () => {
    const onRefresh = jest.fn();
    renderHook(() => useGitAutoRefresh({ projectId: 'proj1', enabled: true, onRefresh }));
    act(() => {
      for (const fileNodeId of ['n1', 'n2']) capturedHandlers?.onAgentFileChanged?.({ type: 'agent-file-changed', change: 'created', fileNodeId, grantId: 'g1', approved: false });
    });
    expect(onRefresh).not.toHaveBeenCalled();
    act(() => jest.advanceTimersByTime(GIT_REFRESH_TREE_SETTLE_MS));
    expect(onRefresh).toHaveBeenCalledTimes(1);
  });

  test('refreshes at once when a git operation finished, and on return when the tab was hidden', () => {
    const onRefresh = jest.fn();
    renderHook(() => useGitAutoRefresh({ projectId: 'proj1', enabled: true, onRefresh }));
    act(() => capturedHandlers?.onTreeChanged?.({ type: 'tree-changed' }));
    expect(onRefresh).toHaveBeenCalledTimes(1);

    act(() => {
      setVisibility('hidden');
      capturedHandlers?.onTreeChanged?.({ type: 'tree-changed' });
    });
    expect(onRefresh).toHaveBeenCalledTimes(1);
    act(() => {
      setVisibility('visible');
      jest.advanceTimersByTime(GIT_REFRESH_FOCUS_DELAY_MS);
    });
    expect(onRefresh).toHaveBeenCalledTimes(2);
  });

  test('refreshes at once when anyone committed', () => {
    const onRefresh = jest.fn();
    renderHook(() => useGitAutoRefresh({ projectId: 'proj1', enabled: true, onRefresh }));
    act(() => capturedHandlers?.onGitStateChanged?.({ type: 'git-state-changed' }));
    expect(onRefresh).toHaveBeenCalledTimes(1);
  });

  test('refreshes once the edits have settled, not on every keystroke', () => {
    const onRefresh = jest.fn();
    renderHook(() => useGitAutoRefresh({ projectId: 'proj1', enabled: true, onRefresh }));

    act(() => {
      contentChanged();
      jest.advanceTimersByTime(1000);
      contentChanged();
      jest.advanceTimersByTime(1000);
      contentChanged();
    });
    expect(onRefresh).not.toHaveBeenCalled();

    act(() => {
      jest.advanceTimersByTime(GIT_REFRESH_SETTLE_MS);
    });
    expect(onRefresh).toHaveBeenCalledTimes(1);
  });

  test('still refreshes periodically while someone types without pause', () => {
    const onRefresh = jest.fn();
    renderHook(() => useGitAutoRefresh({ projectId: 'proj1', enabled: true, onRefresh }));

    // An event every second for longer than the maximum wait never lets the edits "settle".
    act(() => {
      for (let elapsed = 0; elapsed < GIT_REFRESH_MAX_WAIT_MS; elapsed += 1000) {
        contentChanged();
        jest.advanceTimersByTime(1000);
      }
    });

    expect(onRefresh).toHaveBeenCalledTimes(1);
  });

  test('a structural file-tree change refreshes too', () => {
    const onRefresh = jest.fn();
    renderHook(() => useGitAutoRefresh({ projectId: 'proj1', enabled: true, onRefresh }));

    act(() => {
      capturedHandlers?.onFileTreeEvent?.(TREE_EVENT);
      jest.advanceTimersByTime(GIT_REFRESH_SETTLE_MS);
    });

    expect(onRefresh).toHaveBeenCalledTimes(1);
  });

  test('does nothing for a project that is not connected to git', () => {
    const onRefresh = jest.fn();
    renderHook(() => useGitAutoRefresh({ projectId: 'proj1', enabled: false, onRefresh }));

    act(() => {
      contentChanged();
      jest.advanceTimersByTime(GIT_REFRESH_MAX_WAIT_MS * 2);
      globalThis.dispatchEvent(new Event('focus'));
      jest.advanceTimersByTime(GIT_REFRESH_FOCUS_DELAY_MS * 2);
    });

    expect(onRefresh).not.toHaveBeenCalled();
  });

  test('a change pending while the tab is hidden waits for the tab to come back', () => {
    const onRefresh = jest.fn();
    renderHook(() => useGitAutoRefresh({ projectId: 'proj1', enabled: true, onRefresh }));

    act(() => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
      contentChanged();
      jest.advanceTimersByTime(GIT_REFRESH_MAX_WAIT_MS);
    });
    expect(onRefresh).not.toHaveBeenCalled();

    act(() => {
      setVisibility('visible');
      jest.advanceTimersByTime(GIT_REFRESH_FOCUS_DELAY_MS);
    });
    expect(onRefresh).toHaveBeenCalledTimes(1);
  });

  test('stops refreshing after unmount', () => {
    const onRefresh = jest.fn();
    const { unmount } = renderHook(() => useGitAutoRefresh({ projectId: 'proj1', enabled: true, onRefresh }));

    act(() => contentChanged());
    unmount();
    act(() => {
      jest.advanceTimersByTime(GIT_REFRESH_MAX_WAIT_MS);
      globalThis.dispatchEvent(new Event('focus'));
      jest.advanceTimersByTime(GIT_REFRESH_FOCUS_DELAY_MS);
    });

    expect(onRefresh).not.toHaveBeenCalled();
  });
});

describe('useGitAutoRefresh — file-tree changes', () => {
  test('are read soon after they are announced, a run of them as one', () => {
    const onRefresh = jest.fn();
    renderHook(() => useGitAutoRefresh({ projectId: 'proj1', enabled: true, onRefresh }));

    act(() => {
      capturedHandlers?.onFileTreeEvent?.(TREE_EVENT);
      capturedHandlers?.onFileTreeEvent?.(TREE_EVENT);
      jest.advanceTimersByTime(GIT_REFRESH_TREE_SETTLE_MS);
    });

    expect(onRefresh).toHaveBeenCalledTimes(1);
  });

  test('do not cut short the wait for a live edit that is still to be written', () => {
    const onRefresh = jest.fn();
    renderHook(() => useGitAutoRefresh({ projectId: 'proj1', enabled: true, onRefresh }));

    act(() => {
      contentChanged();
      capturedHandlers?.onFileTreeEvent?.(TREE_EVENT);
      jest.advanceTimersByTime(GIT_REFRESH_TREE_SETTLE_MS);
    });
    expect(onRefresh).not.toHaveBeenCalled();

    act(() => jest.advanceTimersByTime(GIT_REFRESH_SETTLE_MS));
    expect(onRefresh).toHaveBeenCalledTimes(1);
  });
});

describe('useGitAutoRefresh — reporting that a refresh is due', () => {
  test('from the first change until the refresh it caused has been read', async () => {
    const { promise, resolve } = Promise.withResolvers<void>();
    const { result } = renderHook(() =>
      useGitAutoRefresh({ projectId: 'proj1', enabled: true, onRefresh: () => promise }),
    );
    expect(result.current).toBe(false);

    act(() => contentChanged());
    expect(result.current).toBe(true);
    act(() => jest.advanceTimersByTime(GIT_REFRESH_SETTLE_MS));
    expect(result.current).toBe(true);

    await act(async () => resolve());
    expect(result.current).toBe(false);
  });

  test('stays on when another change arrives while the refresh is being read', async () => {
    const { promise, resolve } = Promise.withResolvers<void>();
    const { result } = renderHook(() =>
      useGitAutoRefresh({ projectId: 'proj1', enabled: true, onRefresh: () => promise }),
    );
    act(() => capturedHandlers?.onTreeChanged?.({ type: 'tree-changed' }));
    act(() => contentChanged());

    await act(async () => resolve());
    expect(result.current).toBe(true);

    await act(async () => jest.advanceTimersByTime(GIT_REFRESH_SETTLE_MS));
    expect(result.current).toBe(false);
  });

  test('ends when the refresh fails', async () => {
    const { result } = renderHook(() =>
      useGitAutoRefresh({ projectId: 'proj1', enabled: true, onRefresh: () => Promise.reject(new Error('offline')) }),
    );
    await act(async () => capturedHandlers?.onTreeChanged?.({ type: 'tree-changed' }));
    expect(result.current).toBe(false);
  });
});

describe('useGitAutoRefresh — returning to the tab', () => {
  test('refreshes when the window regains focus, coalescing focus and visibility into one refresh', () => {
    const onRefresh = jest.fn();
    renderHook(() => useGitAutoRefresh({ projectId: 'proj1', enabled: true, onRefresh }));

    act(() => {
      setVisibility('visible');
      globalThis.dispatchEvent(new Event('focus'));
      jest.advanceTimersByTime(GIT_REFRESH_FOCUS_DELAY_MS);
    });

    expect(onRefresh).toHaveBeenCalledTimes(1);
  });

  test('rapid tab switching does not refresh more often than the minimum interval', () => {
    const onRefresh = jest.fn();
    renderHook(() => useGitAutoRefresh({ projectId: 'proj1', enabled: true, onRefresh }));

    act(() => {
      globalThis.dispatchEvent(new Event('focus'));
      jest.advanceTimersByTime(GIT_REFRESH_FOCUS_DELAY_MS);
      globalThis.dispatchEvent(new Event('blur'));
      globalThis.dispatchEvent(new Event('focus'));
      jest.advanceTimersByTime(GIT_REFRESH_FOCUS_DELAY_MS);
    });
    expect(onRefresh).toHaveBeenCalledTimes(1);

    act(() => {
      jest.advanceTimersByTime(GIT_REFRESH_MIN_FOCUS_INTERVAL_MS);
      globalThis.dispatchEvent(new Event('focus'));
      jest.advanceTimersByTime(GIT_REFRESH_FOCUS_DELAY_MS);
    });
    expect(onRefresh).toHaveBeenCalledTimes(2);
  });

  test('a tab becoming hidden does not refresh', () => {
    const onRefresh = jest.fn();
    renderHook(() => useGitAutoRefresh({ projectId: 'proj1', enabled: true, onRefresh }));

    act(() => {
      setVisibility('hidden');
      jest.advanceTimersByTime(GIT_REFRESH_FOCUS_DELAY_MS * 2);
    });

    expect(onRefresh).not.toHaveBeenCalled();
  });

  test('always calls the latest refresh callback', () => {
    const first = jest.fn();
    const second = jest.fn();
    const { rerender } = renderHook(
      ({ onRefresh }) => useGitAutoRefresh({ projectId: 'proj1', enabled: true, onRefresh }),
      { initialProps: { onRefresh: first } },
    );

    rerender({ onRefresh: second });
    act(() => {
      contentChanged();
      jest.advanceTimersByTime(GIT_REFRESH_SETTLE_MS);
    });

    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledTimes(1);
  });
});
