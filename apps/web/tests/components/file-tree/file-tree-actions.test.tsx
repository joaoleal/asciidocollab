import React from 'react';
import { EMPTY_TEXT_VERSION } from '@asciidocollab/shared';
import { themeSeedContent } from '@/lib/pdf/theme-seed';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { TreeFlashProvider } from '@/components/file-tree/tree-flash';
import { FileTreeActions } from '@/components/file-tree/file-tree-actions';

// Mock Radix dropdown so items render inline for testing
jest.mock('@/components/ui/dropdown-menu', () => ({
  DropdownMenu: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  DropdownMenuTrigger: ({ children, asChild }: { children: React.ReactNode; asChild?: boolean }) =>
    asChild ? <>{children}</> : <div>{children}</div>,
  // Choosing an entry closes the menu, which then says so, as the real one does.
  DropdownMenuContent: ({ children, onCloseAutoFocus }: { children: React.ReactNode; onCloseAutoFocus?: (event: Event) => void }) => (
    <div onClick={() => onCloseAutoFocus?.(new Event('close', { cancelable: true }))}>{children}</div>
  ),
  DropdownMenuItem: ({ children, onSelect, className, disabled }: { children: React.ReactNode; onSelect?: () => void; className?: string; disabled?: boolean }) => (
    <button onClick={onSelect} className={className} disabled={disabled}>{children}</button>
  ),
  DropdownMenuSeparator: () => <hr />,
  DropdownMenuPortal: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

// Mock Radix dialog to render inline with controlled open state
jest.mock('@radix-ui/react-dialog', () => ({
  Root: ({ children, open, onOpenChange }: { children: React.ReactNode; open?: boolean; onOpenChange?: (open: boolean) => void }) =>
    open ? (
      <div data-testid="dialog-root">
        {children}
        <button data-testid="dialog-dismiss" onClick={() => onOpenChange?.(false)}>dismiss</button>
      </div>
    ) : <div data-testid="dialog-root-closed">{children}</div>,
  Portal: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  Overlay: () => null,
  Content: ({ children }: { children: React.ReactNode }) => <div data-testid="dialog-content">{children}</div>,
  Title: ({ children }: { children: React.ReactNode }) => <h2>{children}</h2>,
  Description: ({ children }: { children: React.ReactNode }) => <p>{children}</p>,
  Close: ({ children, asChild }: { children: React.ReactNode; asChild?: boolean }) =>
    asChild ? <>{children}</> : <button>{children}</button>,
}));

// Mock ConfirmationDialog
jest.mock('@/components/confirmation-dialog', () => ({
  ConfirmationDialog: ({
    open,
    title,
    description,
    risk,
    error,
    onConfirm,
    onOpenChange,
  }: {
    open: boolean;
    title: string;
    description: string;
    risk?: string;
    error?: string | null;
    onConfirm: () => void;
    onOpenChange: (v: boolean) => void;
  }) => open ? (
    <div data-testid="confirmation-dialog">
      <p data-testid="confirm-title">{title}</p>
      <p data-testid="confirm-description">{description}{risk}</p>
      {error && <p role="alert">{error}</p>}
      <button data-testid="confirm-button" onClick={onConfirm}>Confirm</button>
      <button data-testid="cancel-button" onClick={() => onOpenChange(false)}>Cancel</button>
    </div>
  ) : null,
}));

jest.mock('@/lib/api/file-tree', () => ({
  createFolder: jest.fn().mockResolvedValue({ fileNodeId: 'new-folder', path: '/new-folder' }),
  createFileNode: jest.fn().mockResolvedValue({ fileNodeId: 'new-file', path: '/new-file.adoc' }),
  renameFileNode: jest.fn().mockResolvedValue([]),
  describeUnrewrittenReferences: jest.requireActual('@/lib/api/file-tree').describeUnrewrittenReferences,
  moveFileNode: jest.fn().mockResolvedValue([]),
  deleteFileNode: jest.fn().mockResolvedValue(undefined),
  FileTreeApiError: class FileTreeApiError extends Error {
    constructor(public status: number, public code: string, message: string) { super(message); }
  },
}));

jest.mock('@/lib/api/file-content', () => ({
  ...jest.requireActual('@/lib/api/file-content'),
  saveDocumentContent: jest.fn().mockResolvedValue({ etag: null }),
}));

const mockOnFiles = jest.fn();
jest.mock('@/hooks/use-drop-upload', () => ({
  useDropUpload: () => ({ onFiles: mockOnFiles, progress: [], clearProgress: jest.fn() }),
}));

/** The refusal the open name dialog shows above its buttons. */
async function findDialogRefusal(): Promise<HTMLElement> {
  return within(await screen.findByTestId('dialog-content')).findByRole('alert');
}

function openRenameAndConfirm() {
  fireEvent.click(screen.getByText(/Rename/i));
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'renamed.adoc' } });
  fireEvent.click(within(screen.getByTestId('dialog-content')).getByRole('button', { name: 'Rename' }));
}

describe('FileTreeActions', () => {
  const projectId = 'proj-1';
  const fileNodeId = 'node-1';
  const parentId = 'parent-1';

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('folder node with canCreate shows New File, New Folder, Rename, Delete (no Move)', () => {
    render(
      <FileTreeActions
        projectId={projectId}
        fileNodeId={fileNodeId}
        parentId={parentId}
        nodeType="folder"
        nodeName="src"
        hasChildren={false}
        canCreate
        onUpdate={jest.fn()}
        onError={jest.fn()}
      />,
    );

    expect(screen.getByText(/New File/i)).toBeInTheDocument();
    expect(screen.getByText(/New Folder/i)).toBeInTheDocument();
    expect(screen.getByText(/Rename/i)).toBeInTheDocument();
    expect(screen.getByText(/Delete/i)).toBeInTheDocument();
    expect(screen.queryByText(/^Move$/i)).not.toBeInTheDocument();
  });

  it('file node shows Rename and Delete but not New File or New Folder', () => {
    render(
      <FileTreeActions
        projectId={projectId}
        fileNodeId={fileNodeId}
        parentId={parentId}
        nodeType="file"
        nodeName="test.adoc"
        hasChildren={false}
        onUpdate={jest.fn()}
        onError={jest.fn()}
      />,
    );

    expect(screen.queryByText(/New File/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/New Folder/i)).not.toBeInTheDocument();
    expect(screen.getByText(/Rename/i)).toBeInTheDocument();
    expect(screen.getByText(/Delete/i)).toBeInTheDocument();
  });

  // Rename uses Dialog, NOT window.prompt
  it('clicking Rename opens a Dialog with pre-filled input, and does NOT call window.prompt', () => {
    const promptSpy = jest.spyOn(globalThis, 'prompt').mockReturnValue(null);

    render(
      <FileTreeActions
        projectId={projectId}
        fileNodeId={fileNodeId}
        parentId={parentId}
        nodeType="file"
        nodeName="test.adoc"
        hasChildren={false}
        onUpdate={jest.fn()}
        onError={jest.fn()}
      />,
    );

    fireEvent.click(screen.getByText(/Rename/i));

    expect(promptSpy).not.toHaveBeenCalled();
    expect(screen.getByTestId('dialog-content')).toBeInTheDocument();
    const input = screen.getByRole('textbox');
    expect(input).toHaveValue('test.adoc');

    promptSpy.mockRestore();
  });

  // C4: input dialog must stay open when API returns an error so user keeps their input
  // The mock Dialog.Root renders data-testid="dialog-root" when open=true,
  // and data-testid="dialog-root-closed" when open=false.
  it('Rename Dialog stays open (dialog-root visible) when renameFileNode returns an error', async () => {
    const { renameFileNode } = jest.requireMock('@/lib/api/file-tree');
    renameFileNode.mockRejectedValueOnce(new Error('Server error'));

    render(
      <FileTreeActions
        projectId={projectId}
        fileNodeId={fileNodeId}
        parentId={parentId}
        nodeType="file"
        nodeName="test.adoc"
        hasChildren={false}
        onUpdate={jest.fn()}
        onError={jest.fn()}
      />,
    );

    fireEvent.click(screen.getByText(/Rename/i));
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'taken.adoc' } });
    fireEvent.click(within(screen.getByTestId('dialog-content')).getByRole('button', { name: 'Rename' }));

    await waitFor(() => expect(renameFileNode).toHaveBeenCalled());
    // open=true → dialog-root; open=false → dialog-root-closed. Must stay open.
    expect(screen.getByTestId('dialog-root')).toBeInTheDocument();
    expect(screen.queryByTestId('dialog-root-closed')).not.toBeInTheDocument();
  });

  it('Rename Dialog: typing new name and confirming calls renameFileNode', async () => {
    const { renameFileNode } = jest.requireMock('@/lib/api/file-tree');
    render(
      <FileTreeActions
        projectId={projectId}
        fileNodeId={fileNodeId}
        parentId={parentId}
        nodeType="file"
        nodeName="test.adoc"
        hasChildren={false}
        onUpdate={jest.fn()}
        onError={jest.fn()}
      />,
    );

    fireEvent.click(screen.getByText(/Rename/i));
    const input = screen.getByRole('textbox');
    fireEvent.change(input, { target: { value: 'renamed.adoc' } });
    fireEvent.click(within(screen.getByTestId('dialog-content')).getByRole('button', { name: 'Rename' }));

    await waitFor(() => expect(renameFileNode).toHaveBeenCalledWith(projectId, fileNodeId, 'renamed.adoc'));
  });

  it('Rename Dialog: says while the name is typed that documents cannot refer to it', () => {
    render(
      <FileTreeActions
        projectId={projectId}
        fileNodeId={fileNodeId}
        parentId={parentId}
        nodeType="file"
        nodeName="test.adoc"
        hasChildren={false}
        onUpdate={jest.fn()}
        onError={jest.fn()}
      />,
    );

    fireEvent.click(screen.getByText(/Rename/i));
    const input = screen.getByRole('textbox');
    fireEvent.change(input, { target: { value: 'shot [1] 50%.png' } });
    expect(screen.queryByText(/Documents will not be able to refer to it/)).not.toBeInTheDocument();

    fireEvent.change(input, { target: { value: 'shot%20final.png' } });
    expect(screen.getByText(/Documents will not be able to refer to it: .*"%20"/)).toBeInTheDocument();
    expect(input).toHaveAttribute('aria-describedby', 'file-tree-name-reference-note');
  });

  it('Rename Dialog: reports the references the server had to leave at the old name', async () => {
    const { renameFileNode } = jest.requireMock('@/lib/api/file-tree');
    renameFileNode.mockResolvedValueOnce(['book.adoc still refers to "test.adoc": why.']);
    const onError = jest.fn();
    render(
      <FileTreeActions
        projectId={projectId}
        fileNodeId={fileNodeId}
        parentId={parentId}
        nodeType="file"
        nodeName="test.adoc"
        hasChildren={false}
        onUpdate={jest.fn()}
        onError={onError}
      />,
    );

    fireEvent.click(screen.getByText(/Rename/i));
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'test%20b.adoc' } });
    fireEvent.click(within(screen.getByTestId('dialog-content')).getByRole('button', { name: 'Rename' }));

    await waitFor(() =>
      expect(onError).toHaveBeenLastCalledWith(
        'Renamed, but one reference still points at the old name: book.adoc still refers to "test.adoc": why.',
      ),
    );
  });

  // Delete file/empty folder — ConfirmationDialog appears; confirming calls deleteFileNode
  it('clicking Delete opens ConfirmationDialog for file/empty-folder', async () => {
    const onUpdate = jest.fn();
    const { deleteFileNode } = jest.requireMock('@/lib/api/file-tree');
    render(
      <FileTreeActions
        projectId={projectId}
        fileNodeId={fileNodeId}
        parentId={parentId}
        nodeType="file"
        nodeName="test.adoc"
        hasChildren={false}
        onUpdate={onUpdate}
        onError={jest.fn()}
      />,
    );

    fireEvent.click(screen.getByText(/Delete/i));

    expect(screen.getByTestId('confirmation-dialog')).toBeInTheDocument();
    expect(screen.getByTestId('confirm-title')).toHaveTextContent('Delete test.adoc?');

    fireEvent.click(screen.getByTestId('confirm-button'));
    await waitFor(() => expect(deleteFileNode).toHaveBeenCalledWith(projectId, fileNodeId));
    // C1: dialog must close after successful delete
    await waitFor(() => expect(screen.queryByTestId('confirmation-dialog')).not.toBeInTheDocument());
  });

  // Delete non-empty folder — ConfirmationDialog with "also delete all files inside" warning
  it('Delete non-empty folder shows warning in ConfirmationDialog', () => {
    render(
      <FileTreeActions
        projectId={projectId}
        fileNodeId={fileNodeId}
        parentId={parentId}
        nodeType="folder"
        nodeName="src"
        hasChildren={true}
        onUpdate={jest.fn()}
        onError={jest.fn()}
      />,
    );

    fireEvent.click(screen.getByText(/Delete/i));

    expect(screen.getByTestId('confirmation-dialog')).toBeInTheDocument();
    expect(screen.getByTestId('confirm-description')).toHaveTextContent(/This will also delete all files inside/i);
  });

  // Create file — Dialog with input defaulted to "new-document.adoc"
  it('clicking New File opens Dialog with default filename input', async () => {
    const { createFileNode } = jest.requireMock('@/lib/api/file-tree');
    render(
      <FileTreeActions
        projectId={projectId}
        fileNodeId={fileNodeId}
        parentId={parentId}
        nodeType="folder"
        nodeName="src"
        hasChildren={false}
        canCreate
        onUpdate={jest.fn()}
        onError={jest.fn()}
      />,
    );

    fireEvent.click(screen.getByText(/New File/i));

    expect(screen.getByTestId('dialog-content')).toBeInTheDocument();
    const input = screen.getByRole('textbox');
    expect(input).toHaveValue('new-document.adoc');

    fireEvent.click(screen.getByRole('button', { name: 'Create' }));
    await waitFor(() => expect(createFileNode).toHaveBeenCalledWith(projectId, fileNodeId, 'new-document.adoc'));
  });

  it('fills a new theme with the default theme only while it is still the empty file it was created as', async () => {
    const { createFileNode } = jest.requireMock('@/lib/api/file-tree');
    const { saveDocumentContent } = jest.requireMock('@/lib/api/file-content');
    createFileNode.mockResolvedValueOnce({ fileNodeId: 'new-theme', path: '/print-theme.yml' });
    render(
      <FileTreeActions
        projectId={projectId}
        fileNodeId={fileNodeId}
        parentId={parentId}
        nodeType="folder"
        nodeName="src"
        hasChildren={false}
        canCreate
        onUpdate={jest.fn()}
        onError={jest.fn()}
      />,
    );

    fireEvent.click(screen.getByText(/New File/i));
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'print-theme.yml' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create' }));

    await waitFor(() => expect(saveDocumentContent).toHaveBeenCalledWith(projectId, 'new-theme', themeSeedContent(), EMPTY_TEXT_VERSION));
  });

  // Behind an open dialog the tree's alert is hidden from screen readers, so the refusal is said in the dialog.
  it('a refused rename says why in the dialog, which stays open, and not in the tree', async () => {
    const { renameFileNode } = jest.requireMock('@/lib/api/file-tree');
    renameFileNode.mockRejectedValueOnce(new Error('Name is invalid.'));
    const onError = jest.fn();

    render(
      <FileTreeActions
        projectId={projectId}
        fileNodeId={fileNodeId}
        parentId={parentId}
        nodeType="file"
        nodeName="test.adoc"
        hasChildren={false}
        onUpdate={jest.fn()}
        onError={onError}
      />,
    );

    fireEvent.click(screen.getByText(/Rename/i));
    fireEvent.click(within(screen.getByTestId('dialog-content')).getByRole('button', { name: 'Rename' }));

    expect(await findDialogRefusal()).toHaveTextContent('Name is invalid.');
    expect(screen.getByRole('textbox')).toBeInTheDocument();
    expect(onError).not.toHaveBeenCalledWith('Name is invalid.');
  });

  it('shows navigation items when their callbacks are provided', () => {
    render(
      <FileTreeActions
        projectId={projectId}
        fileNodeId={fileNodeId}
        parentId={parentId}
        nodeType="folder"
        nodeName="root"
        hasChildren={false}
        isRoot
        onFind={jest.fn()}
        onCollapseAll={jest.fn()}
        onExpandAll={jest.fn()}
        onRevealInTree={jest.fn()}
        hasSelection
      />,
    );
    expect(screen.getByText(/Find File/i)).toBeInTheDocument();
    expect(screen.getByText(/Collapse All/i)).toBeInTheDocument();
    expect(screen.getByText(/Expand All/i)).toBeInTheDocument();
    expect(screen.getByText(/Reveal in Tree/i)).toBeInTheDocument();
  });

  it('calls each navigation callback when its item is clicked', () => {
    const onFind = jest.fn();
    const onCollapseAll = jest.fn();
    const onExpandAll = jest.fn();
    const onRevealInTree = jest.fn();
    render(
      <FileTreeActions
        projectId={projectId}
        fileNodeId={fileNodeId}
        parentId={parentId}
        nodeType="folder"
        nodeName="root"
        hasChildren={false}
        isRoot
        onFind={onFind}
        onCollapseAll={onCollapseAll}
        onExpandAll={onExpandAll}
        onRevealInTree={onRevealInTree}
        hasSelection
      />,
    );
    fireEvent.click(screen.getByText(/Find File/i));
    fireEvent.click(screen.getByText(/Collapse All/i));
    fireEvent.click(screen.getByText(/Expand All/i));
    fireEvent.click(screen.getByText(/Reveal in Tree/i));
    expect(onFind).toHaveBeenCalledTimes(1);
    expect(onCollapseAll).toHaveBeenCalledTimes(1);
    expect(onExpandAll).toHaveBeenCalledTimes(1);
    expect(onRevealInTree).toHaveBeenCalledTimes(1);
  });

  it('"Reveal in Tree" is disabled when hasSelection is false', () => {
    render(
      <FileTreeActions
        projectId={projectId}
        fileNodeId={fileNodeId}
        parentId={parentId}
        nodeType="folder"
        nodeName="root"
        hasChildren={false}
        isRoot
        onRevealInTree={jest.fn()}
        hasSelection={false}
      />,
    );
    expect(screen.getByText(/Reveal in Tree/i).closest('button')).toBeDisabled();
  });

  it('"Reveal in Tree" is enabled when hasSelection is true', () => {
    render(
      <FileTreeActions
        projectId={projectId}
        fileNodeId={fileNodeId}
        parentId={parentId}
        nodeType="folder"
        nodeName="root"
        hasChildren={false}
        isRoot
        onRevealInTree={jest.fn()}
        hasSelection
      />,
    );
    expect(screen.getByText(/Reveal in Tree/i).closest('button')).not.toBeDisabled();
  });

  it('dismissing the input dialog (onOpenChange=false) closes it', () => {
    render(
      <FileTreeActions
        projectId={projectId}
        fileNodeId={fileNodeId}
        parentId={parentId}
        nodeType="file"
        nodeName="test.adoc"
        hasChildren={false}
        onUpdate={jest.fn()}
        onError={jest.fn()}
      />,
    );
    fireEvent.click(screen.getByText(/Rename/i));
    expect(screen.getByTestId('dialog-root')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('dialog-dismiss'));
    expect(screen.queryByTestId('dialog-root')).not.toBeInTheDocument();
  });

  it('dismissing the delete confirmation (onOpenChange=false) closes it', () => {
    render(
      <FileTreeActions
        projectId={projectId}
        fileNodeId={fileNodeId}
        parentId={parentId}
        nodeType="file"
        nodeName="test.adoc"
        hasChildren={false}
        onUpdate={jest.fn()}
        onError={jest.fn()}
      />,
    );
    fireEvent.click(screen.getByText(/Delete/i));
    expect(screen.getByTestId('confirmation-dialog')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('cancel-button'));
    expect(screen.queryByTestId('confirmation-dialog')).not.toBeInTheDocument();
  });

  it('clicking New Folder opens Dialog with default folder name input', async () => {
    const { createFolder } = jest.requireMock('@/lib/api/file-tree');
    render(
      <FileTreeActions
        projectId={projectId}
        fileNodeId={fileNodeId}
        parentId={parentId}
        nodeType="folder"
        nodeName="src"
        hasChildren={false}
        canCreate
        onUpdate={jest.fn()}
        onError={jest.fn()}
      />,
    );

    fireEvent.click(screen.getByText(/New Folder/i));

    expect(screen.getByTestId('dialog-content')).toBeInTheDocument();
    const input = screen.getByRole('textbox');
    expect(input).toHaveValue('New Folder');

    fireEvent.click(screen.getByRole('button', { name: 'Create' }));
    await waitFor(() => expect(createFolder).toHaveBeenCalledWith(projectId, fileNodeId, 'New Folder'));
  });
});

// ── Download action ──────────────────────────────────────────────────────────

describe('FileTreeActions — Download', () => {
  const projectId = 'proj-1';
  const fileNodeId = 'node-file-1';
  const parentId = 'parent-1';

  it('renders "Download" option for FILE nodes', () => {
    render(
      <FileTreeActions
        projectId={projectId}
        fileNodeId={fileNodeId}
        parentId={parentId}
        nodeType="file"
        nodeName="readme.adoc"
        hasChildren={false}
      />,
    );
    expect(screen.getByText(/download/i)).toBeInTheDocument();
  });

  it('does NOT render "Download" option for FOLDER nodes', () => {
    render(
      <FileTreeActions
        projectId={projectId}
        fileNodeId={fileNodeId}
        parentId={parentId}
        nodeType="folder"
        nodeName="src"
        hasChildren={false}
      />,
    );
    expect(screen.queryByText(/download/i)).not.toBeInTheDocument();
  });

  it('Download <a> element has correct href pointing to file download endpoint', () => {
    render(
      <FileTreeActions
        projectId={projectId}
        fileNodeId={fileNodeId}
        parentId={parentId}
        nodeType="file"
        nodeName="readme.adoc"
        hasChildren={false}
      />,
    );
    const downloadLink = screen.getByRole('link', { name: /download/i });
    expect(downloadLink).toHaveAttribute('href', expect.stringContaining(`/projects/${projectId}/files/${fileNodeId}/download`));
  });

  it('Download <a> element has the download attribute set (native browser download)', () => {
    render(
      <FileTreeActions
        projectId={projectId}
        fileNodeId={fileNodeId}
        parentId={parentId}
        nodeType="file"
        nodeName="readme.adoc"
        hasChildren={false}
      />,
    );
    const downloadLink = screen.getByRole('link', { name: /download/i });
    expect(downloadLink).toHaveAttribute('download');
  });
});

// ── Issue 3: Download ZIP in Files root menu ─────────────────────────────────

describe('FileTreeActions — Download ZIP (root)', () => {
  const projectId = 'proj-1';
  const fileNodeId = 'root-id';
  const parentId = '';

  it('renders "Download ZIP" option for the root (isRoot=true) node', () => {
    render(
      <FileTreeActions
        projectId={projectId}
        fileNodeId={fileNodeId}
        parentId={parentId}
        nodeType="folder"
        nodeName="root"
        hasChildren={false}
        isRoot
      />,
    );
    expect(screen.getByText(/download zip/i)).toBeInTheDocument();
  });

  it('Download ZIP <a> has correct href pointing to the project download endpoint', () => {
    render(
      <FileTreeActions
        projectId={projectId}
        fileNodeId={fileNodeId}
        parentId={parentId}
        nodeType="folder"
        nodeName="root"
        hasChildren={false}
        isRoot
      />,
    );
    const link = screen.getByRole('link', { name: /download zip/i });
    expect(link).toHaveAttribute('href', expect.stringContaining(`/projects/${projectId}/download`));
    expect(link).toHaveAttribute('download');
  });

  it('non-root folders do NOT show "Download ZIP"', () => {
    render(
      <FileTreeActions
        projectId={projectId}
        fileNodeId={fileNodeId}
        parentId={parentId}
        nodeType="folder"
        nodeName="src"
        hasChildren={false}
      />,
    );
    expect(screen.queryByText(/download zip/i)).not.toBeInTheDocument();
  });

  describe('handleAction error and optional-callback branches', () => {
    const baseProperties = {
      projectId,
      fileNodeId,
      parentId,
      nodeType: 'file' as const,
      nodeName: 'test.adoc',
      hasChildren: false,
    };

    it('reports a friendly message on a 409 conflict', async () => {
      const { renameFileNode, FileTreeApiError } = jest.requireMock('@/lib/api/file-tree');
      renameFileNode.mockRejectedValueOnce(new FileTreeApiError(409, 'CONFLICT', 'exists'));
      const onError = jest.fn();
      render(<FileTreeActions {...baseProperties} onError={onError} onUpdate={jest.fn()} />);
      openRenameAndConfirm();
      expect(await findDialogRefusal()).toHaveTextContent('A file or folder with that name already exists.');
      expect(onError).not.toHaveBeenCalledWith(expect.stringContaining('already exists'));
    });

    it('says that git is at work, not that the name is taken, when that is why it was refused', async () => {
      const { renameFileNode, FileTreeApiError } = jest.requireMock('@/lib/api/file-tree');
      renameFileNode.mockRejectedValueOnce(new FileTreeApiError(409, 'git_operation_in_progress', 'refused'));
      const onError = jest.fn();
      render(<FileTreeActions {...baseProperties} onError={onError} onUpdate={jest.fn()} />);
      openRenameAndConfirm();
      expect(await findDialogRefusal()).toHaveTextContent('Git is changing');
      expect(onError).not.toHaveBeenCalledWith(expect.stringContaining('Git is changing'));
    });

    it('reports a generic message when the failure is not an Error', async () => {
      const { renameFileNode } = jest.requireMock('@/lib/api/file-tree');
      renameFileNode.mockRejectedValueOnce('boom');
      const onError = jest.fn();
      render(<FileTreeActions {...baseProperties} onError={onError} onUpdate={jest.fn()} />);
      openRenameAndConfirm();
      expect(await findDialogRefusal()).toHaveTextContent('An error occurred.');
      expect(onError).not.toHaveBeenCalledWith('An error occurred.');
    });

    it('tolerates missing onError and onUpdate callbacks on success', async () => {
      const { renameFileNode } = jest.requireMock('@/lib/api/file-tree');
      renameFileNode.mockResolvedValueOnce([]);
      render(<FileTreeActions {...baseProperties} />);
      expect(() => openRenameAndConfirm()).not.toThrow();
      await waitFor(() => expect(renameFileNode).toHaveBeenCalled());
    });

    it('confirms the dialog when Enter is pressed in the input', async () => {
      const { renameFileNode } = jest.requireMock('@/lib/api/file-tree');
      render(<FileTreeActions {...baseProperties} onUpdate={jest.fn()} onError={jest.fn()} />);
      fireEvent.click(screen.getByText(/Rename/i));
      const input = screen.getByRole('textbox');
      fireEvent.change(input, { target: { value: 'via-enter.adoc' } });
      fireEvent.keyDown(input, { key: 'a' }); // non-Enter: no submit
      expect(renameFileNode).not.toHaveBeenCalledWith(projectId, fileNodeId, 'via-enter.adoc');
      // Enter in a form's field submits the form; jsdom does not do that step itself.
      fireEvent.submit(input);
      await waitFor(() =>
        expect(renameFileNode).toHaveBeenCalledWith(projectId, fileNodeId, 'via-enter.adoc'),
      );
    });

    it('asks again when deletion fails', async () => {
      const { deleteFileNode } = jest.requireMock('@/lib/api/file-tree');
      deleteFileNode.mockRejectedValueOnce(new Error('delete failed'));
      render(<FileTreeActions {...baseProperties} onUpdate={jest.fn()} onError={jest.fn()} />);
      fireEvent.click(screen.getByText(/Delete/i));
      fireEvent.click(screen.getByTestId('confirm-button'));
      await waitFor(() => expect(deleteFileNode).toHaveBeenCalled());
      const dialog = await screen.findByTestId('confirmation-dialog');
      expect(within(dialog).getByRole('alert')).toHaveTextContent('delete failed');
    });

    it('opens the next name dialog without the last one\'s refusal', async () => {
      const { renameFileNode } = jest.requireMock('@/lib/api/file-tree');
      renameFileNode.mockRejectedValueOnce(new Error('Name is invalid.'));
      render(<FileTreeActions {...baseProperties} onUpdate={jest.fn()} onError={jest.fn()} />);
      openRenameAndConfirm();
      expect(await findDialogRefusal()).toBeInTheDocument();
      fireEvent.click(within(screen.getByTestId('dialog-content')).getByRole('button', { name: 'Cancel' }));
      fireEvent.click(screen.getByText(/Rename/i));
      expect(within(screen.getByTestId('dialog-content')).queryByRole('alert')).not.toBeInTheDocument();
    });
  });

  describe('upload actions', () => {
    const folderProperties = {
      projectId, fileNodeId, parentId,
      nodeType: 'folder' as const, nodeName: 'src', hasChildren: false, canCreate: true,
    };

    it('a folder shows Upload Files… and Upload Folder… with backing inputs', () => {
      render(<FileTreeActions {...folderProperties} onUpdate={jest.fn()} onError={jest.fn()} />);
      expect(screen.getByText(/Upload Files/i)).toBeInTheDocument();
      expect(screen.getByText(/Upload Folder/i)).toBeInTheDocument();
      expect(screen.getByTestId('upload-files-input')).toBeInTheDocument();
      expect(screen.getByTestId('upload-folder-input')).toBeInTheDocument();
    });

    it('a file node shows no upload actions', () => {
      render(
        <FileTreeActions
          projectId={projectId} fileNodeId={fileNodeId} parentId={parentId}
          nodeType="file" nodeName="a.adoc" hasChildren={false}
          onUpdate={jest.fn()} onError={jest.fn()}
        />,
      );
      expect(screen.queryByText(/Upload Files/i)).not.toBeInTheDocument();
      expect(screen.queryByTestId('upload-files-input')).not.toBeInTheDocument();
    });

    it('clicking Upload Files… opens the hidden file picker', () => {
      render(<FileTreeActions {...folderProperties} onUpdate={jest.fn()} onError={jest.fn()} />);
      const input = screen.getByTestId('upload-files-input') as HTMLInputElement;
      const clickSpy = jest.spyOn(input, 'click').mockImplementation(() => {});
      fireEvent.click(screen.getByText(/Upload Files/i));
      expect(clickSpy).toHaveBeenCalled();
    });

    it('clicking Upload Folder… opens the hidden directory picker', () => {
      render(<FileTreeActions {...folderProperties} onUpdate={jest.fn()} onError={jest.fn()} />);
      const input = screen.getByTestId('upload-folder-input') as HTMLInputElement;
      const clickSpy = jest.spyOn(input, 'click').mockImplementation(() => {});
      fireEvent.click(screen.getByText(/Upload Folder/i));
      expect(clickSpy).toHaveBeenCalled();
    });

    it('choosing files runs the upload via onFiles', () => {
      render(<FileTreeActions {...folderProperties} onUpdate={jest.fn()} onError={jest.fn()} />);
      const input = screen.getByTestId('upload-files-input');
      const file = new File(['x'], 'x.txt', { type: 'text/plain' });
      fireEvent.change(input, { target: { files: [file] } });
      expect(mockOnFiles).toHaveBeenCalled();
    });
  });

  describe('copy path', () => {
    it('copies the project-relative path (no leading slash) to the clipboard', () => {
      const writeText = jest.fn();
      Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
      render(
        <FileTreeActions
          projectId={projectId} fileNodeId={fileNodeId} parentId={parentId}
          nodeType="file" nodeName="pic.png" nodePath="/New Folder/pic.png" hasChildren={false}
          onUpdate={jest.fn()} onError={jest.fn()}
        />,
      );
      fireEvent.click(screen.getByText(/Copy path/i));
      expect(writeText).toHaveBeenCalledWith('New Folder/pic.png');
    });

    it('does not show Copy path for the root node', () => {
      render(
        <FileTreeActions
          projectId={projectId} fileNodeId={fileNodeId} parentId="" isRoot
          nodeType="folder" nodeName="root" nodePath="/" hasChildren
          onUpdate={jest.fn()} onError={jest.fn()}
        />,
      );
      expect(screen.queryByText(/Copy path/i)).not.toBeInTheDocument();
    });
  });

  describe('flashes the row of what the user just made or renamed', () => {
    /** Renders the actions inside a tree flash whose `flash` the test watches. */
    function renderWithFlash(nodeType: 'file' | 'folder') {
      const flash = jest.fn();
      render(
        <TreeFlashProvider value={{ flashing: new Set(), leaving: new Set(), flash, settle: jest.fn() }}>
          <FileTreeActions
            projectId={projectId}
            fileNodeId={fileNodeId}
            parentId={parentId}
            nodeType={nodeType}
            nodeName={nodeType === 'folder' ? 'src' : 'test.adoc'}
            hasChildren={false}
            canCreate
            onUpdate={jest.fn()}
            onError={jest.fn()}
          />
        </TreeFlashProvider>,
      );
      return flash;
    }

    it.each([
      ['New File', 'new.adoc', 'new-file'],
      ['New Folder', 'chapters', 'new-folder'],
    ])('after %s, the created node', async (entry, name, createdId) => {
      const flash = renderWithFlash('folder');
      fireEvent.click(screen.getByText(new RegExp(entry, 'i')));
      fireEvent.change(screen.getByRole('textbox'), { target: { value: name } });
      fireEvent.click(within(screen.getByTestId('dialog-content')).getByRole('button', { name: 'Create' }));
      await waitFor(() => expect(flash).toHaveBeenCalledWith(createdId));
      expect(flash).toHaveBeenCalledTimes(1);
    });

    it('after a rename, the renamed node', async () => {
      const flash = renderWithFlash('file');
      openRenameAndConfirm();
      await waitFor(() => expect(flash).toHaveBeenCalledWith(fileNodeId));
    });

    it('not when the rename is refused', async () => {
      const { renameFileNode } = jest.requireMock('@/lib/api/file-tree');
      renameFileNode.mockRejectedValueOnce(new Error('taken'));
      const flash = renderWithFlash('file');
      openRenameAndConfirm();
      await findDialogRefusal();
      expect(flash).not.toHaveBeenCalled();
    });
  });
});
