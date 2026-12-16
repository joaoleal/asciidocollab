import { renderHook, waitFor } from '@testing-library/react';
import { useOpenDocuments, YOU } from '@/hooks/use-open-documents';
import { FileTreeApiError, fetchProjectFileTree } from '@/lib/api/file-tree';
import type { FileTreeNode } from '@/components/file-tree/types';
import type { ParticipantPresence } from '@/hooks/use-collab-presence';

jest.mock('@/lib/api/file-tree', () => ({
  ...jest.requireActual('@/lib/api/file-tree'),
  fetchProjectFileTree: jest.fn(),
}));

const mockFetchTree = jest.mocked(fetchProjectFileTree);

function node(id: string, path: string, children: FileTreeNode[] = []): FileTreeNode {
  return {
    id,
    name: path.split('/').pop() ?? path,
    type: children.length > 0 ? 'folder' : 'file',
    path,
    parentId: null,
    children,
  };
}

const TREE = node('root', '/', [
  node('f-intro', '/intro.adoc'),
  node('d-ch', '/chapters', [node('f-one', '/chapters/one.adoc'), node('f-two', '/chapters/two.adoc')]),
]);

function peer(userId: string, name: string): ParticipantPresence {
  return { clientId: Number(userId.replaceAll(/\D/g, '')) || 1, userId, name, color: '#000', colorLight: '#111' };
}

describe('useOpenDocuments', () => {
  beforeEach(() => mockFetchTree.mockReset());

  it('names every open document and who has it open, the viewer first as "you"', async () => {
    mockFetchTree.mockResolvedValue(TREE);
    const presence = new Map([
      ['f-one', [peer('u2', 'Alice'), peer('u3', 'Bob')]],
      ['f-intro', [peer('u2', 'Alice')]],
    ]);

    const { result } = renderHook(() =>
      useOpenDocuments({ projectId: 'p1', enabled: true, presenceByFile: presence, ownOpenFile: { nodeId: 'f-one', path: '/chapters/one.adoc' } }),
    );

    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.documents).toEqual([
      { path: 'chapters/one.adoc', openBy: [YOU, 'Alice', 'Bob'] },
      { path: 'intro.adoc', openBy: ['Alice'] },
    ]);
  });

  it('does not fetch anything while disabled', () => {
    renderHook(() => useOpenDocuments({ projectId: 'p1', enabled: false, presenceByFile: new Map(), ownOpenFile: null }));
    expect(mockFetchTree).not.toHaveBeenCalled();
  });

  it('needs no fetch when only the viewer has a document open', async () => {
    const { result } = renderHook(() =>
      useOpenDocuments({ projectId: 'p1', enabled: true, presenceByFile: new Map(), ownOpenFile: { nodeId: 'f-two', path: '/chapters/two.adoc' } }),
    );

    expect(result.current.documents).toEqual([{ path: 'chapters/two.adoc', openBy: [YOU] }]);
    expect(result.current.loading).toBe(false);
    expect(mockFetchTree).not.toHaveBeenCalled();
  });

  it('still names the people when the tree answers with an HTTP error, without the paths it could not resolve', async () => {
    mockFetchTree.mockRejectedValue(new FileTreeApiError(500, 'ERROR', 'Failed to load files'));
    const presence = new Map([['f-one', [peer('u2', 'Alice')]]]);

    const { result } = renderHook(() =>
      useOpenDocuments({ projectId: 'p1', enabled: true, presenceByFile: presence, ownOpenFile: { nodeId: 'f-intro', path: '/intro.adoc' } }),
    );

    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.documents).toEqual([
      { path: 'intro.adoc', openBy: [YOU] },
      { path: null, openBy: ['Alice'] },
    ]);
  });

  it('settles (not stuck loading) when the tree request fails on the network', async () => {
    mockFetchTree.mockRejectedValue(new TypeError('Failed to fetch'));
    const presence = new Map([['f-one', [peer('u2', 'Alice')]]]);

    const { result } = renderHook(() =>
      useOpenDocuments({ projectId: 'p1', enabled: true, presenceByFile: presence, ownOpenFile: null }),
    );

    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.documents).toEqual([{ path: null, openBy: ['Alice'] }]);
  });
});
