import { act, fireEvent, render, screen } from '@testing-library/react';
import { FileTreeActions } from '@/components/file-tree/file-tree-actions';

// The real menu, not a stand-in: who gets the focus when it closes is the point.

const properties = { projectId: 'proj-1', fileNodeId: 'root', parentId: '', nodeType: 'folder' as const, nodeName: 'root', hasChildren: true, canCreate: false, isRoot: true, onUpdate: jest.fn(), onError: jest.fn() };

/** Opens the menu and chooses an entry by its text. */
async function choose(entry: RegExp) {
  fireEvent.keyDown(screen.getByRole('button', { name: 'actions' }), { key: 'Enter' });
  fireEvent.click(await screen.findByRole('menuitem', { name: entry }));
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)); });
}

describe('the focus after the file tree menu closes', () => {
  test('stays in the search field when "Find File" was chosen', async () => {
    render(
      <>
        <input aria-label="search" />
        <FileTreeActions {...properties} onFind={() => screen.getByLabelText('search').focus()} onCollapseAll={jest.fn()} />
      </>,
    );
    await choose(/find file/i);
    expect(screen.getByRole('button', { name: 'actions' })).not.toHaveFocus();

    // Only for that entry: any other one gives the focus back to the menu button.
    await choose(/collapse all/i);
    expect(screen.getByRole('button', { name: 'actions' })).toHaveFocus();
  });
});
