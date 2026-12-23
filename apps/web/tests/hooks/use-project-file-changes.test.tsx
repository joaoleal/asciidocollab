import { renderHook } from '@testing-library/react';
import { useFileTreeEvents, type ProjectEventHandlers } from '@/hooks/use-file-tree-events';
import { useProjectFileChanges } from '@/hooks/use-project-file-changes';

jest.mock('@/hooks/use-file-tree-events', () => ({ useFileTreeEvents: jest.fn() }));

const mockEvents = jest.mocked(useFileTreeEvents);

function subscribe() {
  const onFileChanged = jest.fn();
  const onAllFilesChanged = jest.fn();
  renderHook(() => useProjectFileChanges('p1', { onFileChanged, onAllFilesChanged }));
  const send: ProjectEventHandlers = mockEvents.mock.lastCall?.[1] ?? {};
  return { onFileChanged, onAllFilesChanged, send };
}

const NODE = { fileNodeId: 'n1', name: 'arch.png', path: '/images/arch.png', parentId: null };

describe('useProjectFileChanges', () => {
  beforeEach(() => mockEvents.mockReset());

  it.each(['created', 'deleted'] as const)('names the one file that was %s, by its project-relative path', (type) => {
    const { send, onFileChanged, onAllFilesChanged } = subscribe();

    send.onFileTreeEvent?.({ ...NODE, type, nodeType: 'file' });

    expect(onFileChanged).toHaveBeenCalledWith('images/arch.png');
    expect(onAllFilesChanged).not.toHaveBeenCalled();
  });

  it.each([
    ['renamed', 'file'],
    ['moved', 'file'],
    ['renamed', 'folder'],
    ['deleted', 'folder'],
  ] as const)('counts a %s %s as a change to any file', (type, nodeType) => {
    const { send, onAllFilesChanged } = subscribe();

    send.onFileTreeEvent?.({ ...NODE, type, nodeType });

    expect(onAllFilesChanged).toHaveBeenCalledTimes(1);
  });

  it('counts a git operation as a change to any file', () => {
    const { send, onAllFilesChanged } = subscribe();

    send.onTreeChanged?.({ type: 'tree-changed' });

    expect(onAllFilesChanged).toHaveBeenCalledTimes(1);
  });

  it.each(['created', 'replaced', 'moved', 'deleted'] as const)('counts a file an agent %s as a change to any file', (change) => {
    const { send, onAllFilesChanged } = subscribe();

    send.onAgentFileChanged?.({ type: 'agent-file-changed', change, fileNodeId: 'n1', grantId: 'g1', approved: true });

    expect(onAllFilesChanged).toHaveBeenCalledTimes(1);
  });

  it('counts the return of an interrupted stream as one, but not the first connection', () => {
    const { send, onAllFilesChanged } = subscribe();

    send.onConnected?.();
    expect(onAllFilesChanged).not.toHaveBeenCalled();

    send.onReconnect?.();
    send.onReconnect?.();
    expect(onAllFilesChanged).not.toHaveBeenCalled();
    send.onConnected?.();
    send.onConnected?.();
    expect(onAllFilesChanged).toHaveBeenCalledTimes(1);
  });

  it('ignores a new folder, which holds nothing yet', () => {
    const { send, onFileChanged, onAllFilesChanged } = subscribe();

    send.onFileTreeEvent?.({ ...NODE, type: 'created', nodeType: 'folder' });

    expect(onFileChanged).not.toHaveBeenCalled();
    expect(onAllFilesChanged).not.toHaveBeenCalled();
  });
});
