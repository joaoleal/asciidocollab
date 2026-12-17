import { act, renderHook, waitFor } from '@testing-library/react';
import { useProjectAuxiliaryTextCache } from '@/hooks/use-auxiliary-text-cache';
import { useFileTreeEvents } from '@/hooks/use-file-tree-events';
import { getDocumentContent } from '@/lib/api/file-content';
import { fetchProjectFileTree } from '@/lib/api/file-tree';
import type { FileTreeNode } from '@/components/file-tree/types';

jest.mock('@/lib/api/file-content', () => ({ getDocumentContent: jest.fn() }));
jest.mock('@/lib/api/file-tree', () => ({ fetchProjectFileTree: jest.fn() }));
jest.mock('@/hooks/use-file-tree-events', () => ({ useFileTreeEvents: jest.fn() }));

const mockContent = jest.mocked(getDocumentContent);

function tree(): FileTreeNode {
  return {
    id: 'root',
    name: 'root',
    type: 'folder',
    path: '/',
    parentId: null,
    children: [
      { id: 'theme', name: 'corporate-theme.yml', type: 'file', path: '/corporate-theme.yml', parentId: 'root', children: [] },
    ],
  };
}

describe('useProjectAuxiliaryTextCache', () => {
  it('reads the theme again after a git operation, which names no file', async () => {
    jest.mocked(fetchProjectFileTree).mockResolvedValue(tree());
    mockContent.mockResolvedValue('base:\n');
    const { result } = renderHook(() => useProjectAuxiliaryTextCache('p1', 0, null));
    await waitFor(() => expect(result.current.getAuxiliaryFiles()).toEqual({ 'corporate-theme.yml': 'base:\n' }));
    const versionBefore = result.current.auxiliaryVersion;

    mockContent.mockResolvedValue('base:\n  font-size: 12\n');
    act(() => jest.mocked(useFileTreeEvents).mock.lastCall?.[1].onTreeChanged?.({ type: 'tree-changed' }));

    await waitFor(() =>
      expect(result.current.getAuxiliaryFiles()).toEqual({ 'corporate-theme.yml': 'base:\n  font-size: 12\n' }),
    );
    expect(result.current.auxiliaryVersion).toBeGreaterThan(versionBefore);
  });
});
