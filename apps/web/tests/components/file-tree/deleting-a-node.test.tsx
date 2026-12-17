import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { FileTreeNode } from '@/components/file-tree/file-tree-node';
import { deleteFileNode } from '@/lib/api/file-tree';
import type { NodeActionRequest } from '@/components/file-tree/types';

jest.mock('@/lib/api/file-tree', () => ({ ...jest.requireActual('@/lib/api/file-tree'), deleteFileNode: jest.fn() }));
const mockDelete = jest.mocked(deleteFileNode);

const CHILD = { id: 'file-1', name: 'a.adoc', type: 'file' as const, path: '/big/a.adoc', parentId: 'folder-1', children: [] };
const FOLDER = { id: 'folder-1', name: 'big', type: 'folder' as const, path: '/big', parentId: 'root', children: [CHILD] };

/** Renders the folder, with Delete asked for through the keyboard shortcut's request. */
function renderFolder(actionRequest: NodeActionRequest | null, onToggle = jest.fn(), onUpdate = jest.fn()) {
  return (
    <FileTreeNode
      node={FOLDER}
      depth={0}
      projectId="p1"
      canEdit
      selectedNodeId={null}
      onSelect={jest.fn()}
      onContextMenu={jest.fn()}
      isExpanded
      onToggle={onToggle}
      onUpdate={onUpdate}
      actionRequest={actionRequest}
    />
  );
}

const ask = (nonce: number): NodeActionRequest => ({ nodeId: 'folder-1', action: 'delete', nonce });
const row = () => screen.getByTestId('tree-node-big');

describe('deleting a node from the tree', () => {
  beforeEach(() => mockDelete.mockReset());

  it('shows the deletion on the row until the server is done, and lets nothing else start on it', async () => {
    const { promise, resolve } = Promise.withResolvers<void>();
    mockDelete.mockReturnValue(promise);
    const onToggle = jest.fn();
    const onUpdate = jest.fn();
    const { rerender } = render(renderFolder(null, onToggle, onUpdate));
    rerender(renderFolder(ask(1), onToggle, onUpdate));

    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Delete' }));

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(within(row()).getByRole('status')).toHaveTextContent('Deleting…');
    expect(row()).toHaveAttribute('aria-busy', 'true');
    expect(screen.queryByText('a.adoc')).not.toBeInTheDocument();
    expect(within(row()).queryByRole('button', { name: /actions|menu/i })).not.toBeInTheDocument();

    fireEvent.click(row());
    expect(onToggle).not.toHaveBeenCalled();
    rerender(renderFolder(ask(2), onToggle, onUpdate));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(mockDelete).toHaveBeenCalledTimes(1);

    await act(async () => resolve());
    expect(onUpdate).toHaveBeenCalledTimes(1);
  });

  it('brings the row and the question back when deleting failed', async () => {
    mockDelete.mockRejectedValue(new Error('offline'));
    const { rerender } = render(renderFolder(null));
    rerender(renderFolder(ask(1)));

    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Delete' }));

    await waitFor(() => expect(screen.getByRole('dialog')).toBeInTheDocument());
    expect(screen.queryByText('Deleting…')).not.toBeInTheDocument();
    expect(row()).not.toHaveAttribute('aria-busy');
    expect(screen.getByText('a.adoc')).toBeInTheDocument();
  });
});
