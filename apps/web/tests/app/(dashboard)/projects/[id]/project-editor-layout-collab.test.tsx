import React from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { ProjectEditorLayout } from '@/app/(dashboard)/dashboard/projects/[id]/project-editor-layout';
import type { ConnectionState, SessionRefusal, UseCollabDocumentOptions } from '@/hooks/use-collab-document';
import type { CollabAuthRole, GitOperationStatusDto } from '@asciidocollab/shared';

// the offline read-only fallback and mid-session role
// demotion are derived in the layout (research D6, EditorMode). These tests
// drive the collaboration mode by controlling useCollabDocument + the file
// selection, and assert the props the editor receives.

let mockConnectionState: ConnectionState = 'synced';
let mockCollabRole: CollabAuthRole = 'editor';
let mockRefusal: SessionRefusal | null = null;
/** The project whose deletion ended the editing session. */
let mockDeletedProjectId: string | null = null;
let mockHasSynced = true;
let mockRetrySignal: string | null | undefined;
const mockContentChangedHandlers = new Set<(event: { fileNodeId: string }) => void>();

const mockGit: { operation: GitOperationStatusDto | null; openConflicts: jest.Mock } = {
  operation: null,
  openConflicts: jest.fn(),
};

jest.mock('@/contexts/current-user-context', () => ({
  useCurrentUser: () => ({ userId: 'u-test', displayName: 'Test User', email: 't@example.com', avatarKey: null }),
}));

// Stub the PDF export hook: its worker factory uses `import.meta.url`, which is unloadable under the
// commonjs jest transform, so the real module can never be imported here (mocked by design).
jest.mock('@/hooks/use-pdf-export', () => ({
  usePdfExport: () => ({ exportPdf: jest.fn(), isExporting: false, diagnostics: [] }),
}));
jest.mock('@/hooks/use-html-export', () => ({
  useHtmlExport: () => ({ exportHtml: jest.fn(), isExporting: false, failures: [] }),
}));
jest.mock('@/hooks/use-project-render-config', () => ({
  useProjectRenderConfig: () => ({ config: {}, loading: false, saving: false, error: null, save: jest.fn() }),
}));

// Stub the live PDF preview hook AND its panel: both pull in the PDF worker/pdf.js, whose
// `import.meta.url` is unloadable under the commonjs jest transform, so the real modules can never
// be imported here (mocked by design).
jest.mock('@/hooks/use-pdf-preview', () => ({
  usePdfPreview: () => ({ pdf: undefined, isRendering: false, diagnostics: [] }),
}));
jest.mock('@/components/pdf-preview-panel', () => ({
  PdfPreviewPanel: () => <div data-testid="pdf-preview-panel-mock" />,
}));

// The text of a file that has no shared document; null for one that has.
let mockPlainText: string | null = null;
jest.mock('@/hooks/use-file-selection', () => ({
  useFileSelection: () => ({
    selectedFile: { nodeId: 'n1', nodeName: 'doc.adoc', nodeType: 'file', path: '/doc.adoc' },
    contentState: {
      content: mockPlainText, isLoading: false, error: null, isBinary: false, notFound: false,
      collab: mockPlainText === null ? { yjsStateId: 'y1', role: mockCollabRole } : null,
    },
    selectFile: jest.fn(),
    clearSelection: jest.fn(),
  }),
}));

jest.mock('@/hooks/use-collab-document', () => ({
  useCollabDocument: ({ retrySignal }: UseCollabDocumentOptions) => {
    mockRetrySignal = retrySignal;
    return {
      doc: {}, awareness: {}, connectionState: mockConnectionState, refusal: mockRefusal, hasSynced: mockHasSynced,
      deletedProjectId: mockDeletedProjectId,
    };
  },
}));
jest.mock('@/app/(dashboard)/dashboard/projects/[id]/use-project-git', () => {
  const actual: typeof import('@/app/(dashboard)/dashboard/projects/[id]/use-project-git') =
    jest.requireActual('@/app/(dashboard)/dashboard/projects/[id]/use-project-git');
  return {
    useProjectGit: (options: Parameters<typeof actual.useProjectGit>[0]) => ({
      ...actual.useProjectGit(options),
      activeGitOperation: mockGit.operation,
      setConflictPanelOpen: mockGit.openConflicts,
    }),
  };
});
jest.mock('@/hooks/use-file-tree-events', () => ({
  useFileTreeEvents: (_projectId: string, handlers: { onContentChanged?: (event: { fileNodeId: string }) => void }) => {
    if (handlers.onContentChanged) mockContentChangedHandlers.add(handlers.onContentChanged);
  },
}));

let mockPresence: { enabled: boolean; onProjectDeleted?: () => void } = { enabled: false };
jest.mock('@/hooks/use-project-presence', () => ({
  useProjectPresence: (options: { enabled: boolean; onProjectDeleted?: () => void }) => {
    mockPresence = options;
    return new Map();
  },
}));

let mockUnsent: 'waiting' | null = null;
jest.mock('@/hooks/use-unsent-text', () => ({ useUnsentState: (doc: unknown) => (doc ? mockUnsent : null) }));

const mockGetCollabInfo = jest.fn();
jest.mock('@/lib/api/collab', () => ({ getCollabDocumentInfo: (...a: unknown[]) => mockGetCollabInfo(...a) }));

const mockGetDocumentContent = jest.fn();
jest.mock('@/lib/api/file-content', () => ({
  getDocumentContent: (...a: unknown[]) => mockGetDocumentContent(...a),
  API_BASE_URL: 'http://localhost:4000',
}));

jest.mock('@/hooks/use-editor-preferences', () => ({
  useEditorPreferences: () => ({
    scrollSyncEnabled: false, setScrollSyncEnabled: jest.fn(),
    commentsPanelOpen: false, setCommentsPanelOpen: jest.fn(),
  }),
}));

// Review wiring (feature 038): stub the review hook + members API so a bare mock Y.Doc never
// reaches the real anchor resolution during these collab-focused layout tests.
// The marks on text agents changed have their own suite; the shared document here is a stub.
jest.mock('@/hooks/use-agent-changes', () => ({ useAgentChanges: () => [] }));
jest.mock('@/hooks/use-review-items', () => ({
  useReviewItems: () => ({
    threads: [], ranges: [], anchorStates: new Map(),
    loading: false, error: null, refetch: jest.fn(),
    includeResolved: false, setIncludeResolved: jest.fn(),
  }),
}));
jest.mock('@/lib/api/members', () => ({
  membersApi: { list: jest.fn().mockResolvedValue({ data: { members: [] } }) },
}));

jest.mock('@/hooks/use-last-selection', () => ({
  readLastSelection: () => null,
  useLastSelection: () => ({
    readLastSelection: () => null,
    rememberFile: jest.fn(),
    rememberLine: jest.fn(),
    clearLastSelection: jest.fn(),
  }),
}));

jest.mock('@/components/file-tree/file-tree', () => ({ FileTree: () => <div data-testid="file-tree" /> }));
jest.mock('@/components/asciidoc-preview', () => ({
  AsciiDocPreview: () => <div data-testid="preview" />,
  isAsciiDocFile: (name: string) => name.endsWith('.adoc'),
}));
jest.mock('@/components/image-preview', () => ({ ImagePreview: () => <div /> }));
jest.mock('react-resizable-panels', () => ({
  PanelGroup: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  Panel: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  PanelResizeHandle: () => <div />,
}));

// Capture the props the editor receives.
jest.mock('@/components/editor/asciidoc-editor', () => ({
  AsciiDocEditor: ({ content, canEdit, collab, connectionState, refusalNotice }: {
    content: string; canEdit: boolean; collab?: { role: string } | null; connectionState?: string;
    refusalNotice?: React.ReactNode;
  }) => (
    <div
      data-testid="editor"
      data-can-edit={String(canEdit)}
      data-collab-role={collab?.role ?? 'none'}
      data-connection={connectionState ?? 'none'}
      data-has-notice={String(refusalNotice !== null)}
    >
      {refusalNotice}
      {content}
    </div>
  ),
}));

const defaultProps = {
  projectId: 'p1',
  projectName: 'Proj',
  projectDescription: null,
  projectLanguage: null,
  mainFileNodeId: null,
  canManage: false,
  canEdit: true,
  canModifyFiles: true,
  canManageDictionary: true,
  userId: 'u-test',
};

beforeEach(() => {
  mockConnectionState = 'synced';
  mockCollabRole = 'editor';
  mockRefusal = null;
  mockDeletedProjectId = null;
  mockHasSynced = true;
  mockUnsent = null;
  mockContentChangedHandlers.clear();
  mockGit.operation = null;
  mockGit.openConflicts.mockReset();
  mockGetCollabInfo.mockReset();
  mockGetDocumentContent.mockReset();
  // The cross-file symbol index fetches reachable file content (including the open file, which the
  // assembled outline keeps cached); default to a resolved value so it never reads `.then` of
  // undefined. Individual tests override this when they assert on the fetched content.
  mockGetDocumentContent.mockResolvedValue('');
});

describe('ProjectEditorLayout — offline read-only fallback', () => {
  test('when offline, the editor is read-only, seeded from GET /content, with the offline state', async () => {
    mockConnectionState = 'offline';
    mockHasSynced = false;
    mockGetDocumentContent.mockResolvedValue('= Offline Content');

    render(<ProjectEditorLayout {...defaultProps} />);

    await waitFor(() => {
      expect(screen.getByTestId('editor')).toHaveTextContent('= Offline Content');
    });
    const editor = screen.getByTestId('editor');
    expect(editor).toHaveAttribute('data-can-edit', 'false');
    expect(editor).toHaveAttribute('data-connection', 'offline');
    // The (empty) Yjs binding is dropped offline so the editor renders the REST content.
    expect(editor).toHaveAttribute('data-collab-role', 'none');
    expect(mockGetDocumentContent).toHaveBeenCalledWith('p1', 'n1');
  });
});

describe('ProjectEditorLayout — a file with no shared document', () => {
  afterEach(() => {
    mockPlainText = null;
  });

  test('shows its text read-only, since nothing would save an edit', () => {
    mockPlainText = '= Plain';
    render(<ProjectEditorLayout {...defaultProps} />);
    const editor = screen.getByTestId('editor');
    expect(editor).toHaveTextContent('= Plain');
    expect(editor).toHaveAttribute('data-can-edit', 'false');
  });
});

describe('ProjectEditorLayout — observer role (integration)', () => {
  test('an observer gets a read-only collab editor', () => {
    mockCollabRole = 'observer';
    mockConnectionState = 'synced';

    render(<ProjectEditorLayout {...defaultProps} />);

    const editor = screen.getByTestId('editor');
    expect(editor).toHaveAttribute('data-collab-role', 'observer');
    expect(editor).toHaveAttribute('data-connection', 'synced');
  });
});

describe('ProjectEditorLayout — mid-session role demotion', () => {
  test('a reconnect that re-checks the role to observer flips the editor read-only', async () => {
    mockConnectionState = 'synced';
    mockCollabRole = 'editor';
    mockGetCollabInfo.mockResolvedValue({ yjsStateId: 'y1', role: 'observer' });

    const { rerender } = render(<ProjectEditorLayout {...defaultProps} />);
    expect(screen.getByTestId('editor')).toHaveAttribute('data-collab-role', 'editor');

    // Simulate a drop then restore: reconnecting → synced triggers the role re-check.
    mockConnectionState = 'reconnecting';
    rerender(<ProjectEditorLayout {...defaultProps} />);
    mockConnectionState = 'synced';
    rerender(<ProjectEditorLayout {...defaultProps} />);

    await waitFor(() => {
      expect(screen.getByTestId('editor')).toHaveAttribute('data-collab-role', 'observer');
    });
    expect(mockGetCollabInfo).toHaveBeenCalledWith('p1', 'n1');
  });

  test('a failed role re-check on reconnect keeps the current role (server still rejects observer writes)', async () => {
    mockConnectionState = 'synced';
    mockCollabRole = 'editor';
    mockGetCollabInfo.mockRejectedValue(new Error('network'));

    const { rerender } = render(<ProjectEditorLayout {...defaultProps} />);
    expect(screen.getByTestId('editor')).toHaveAttribute('data-collab-role', 'editor');

    mockConnectionState = 'reconnecting';
    rerender(<ProjectEditorLayout {...defaultProps} />);
    mockConnectionState = 'synced';
    rerender(<ProjectEditorLayout {...defaultProps} />);

    await waitFor(() => expect(mockGetCollabInfo).toHaveBeenCalledWith('p1', 'n1'));
    // The re-check rejected, so the role is unchanged (the editor stays editable).
    expect(screen.getByTestId('editor')).toHaveAttribute('data-collab-role', 'editor');
  });
});

function operation(overrides: Partial<GitOperationStatusDto>): GitOperationStatusDto {
  return { id: 'op-1', kind: 'PULL', state: 'RUNNING', progress: 0, errorCode: null, driftSummary: null, ...overrides };
}

describe('ProjectEditorLayout — a file whose editing session is turned away', () => {
  beforeEach(() => {
    mockConnectionState = 'refused';
    mockRefusal = 'git-operation';
    mockHasSynced = false;
    mockGetDocumentContent.mockResolvedValue('= Saved Content');
    mockGetCollabInfo.mockResolvedValue(null);
  });

  test('shows the text the project holds, read-only, and why', async () => {
    mockGit.operation = operation({});
    render(<ProjectEditorLayout {...defaultProps} />);
    expect(screen.queryByTestId('editor')).not.toBeInTheDocument();
    const editor = await screen.findByTestId('editor');
    expect(editor).toHaveTextContent('= Saved Content');
    expect(editor).toHaveAttribute('data-can-edit', 'false');
    expect(editor).toHaveAttribute('data-collab-role', 'none');
    expect(editor).toHaveTextContent(/A pull is running/);
  });

  test('offers the conflicts to somebody who may resolve them', async () => {
    mockGit.operation = operation({ kind: 'BRANCH_SWITCH', state: 'AWAITING_CONFLICT' });
    render(<ProjectEditorLayout {...defaultProps} />);
    const editor = await screen.findByTestId('editor');
    expect(editor).toHaveTextContent(/branch switch is waiting for a decision/);
    fireEvent.click(within(editor).getByRole('button', { name: 'Open conflicts' }));
    expect(mockGit.openConflicts).toHaveBeenCalledWith(true);
  });

  test('does not offer the conflicts to a viewer', async () => {
    mockGit.operation = operation({ state: 'AWAITING_CONFLICT' });
    render(<ProjectEditorLayout {...defaultProps} canEdit={false} />);
    const editor = await screen.findByTestId('editor');
    expect(within(editor).queryByRole('button', { name: 'Open conflicts' })).not.toBeInTheDocument();
  });

  test('becomes the normal editor when the session is accepted', async () => {
    const { rerender } = render(<ProjectEditorLayout {...defaultProps} />);
    await screen.findByTestId('editor');
    mockConnectionState = 'synced';
    mockRefusal = null;
    mockHasSynced = true;
    rerender(<ProjectEditorLayout {...defaultProps} />);
    const editor = screen.getByTestId('editor');
    expect(editor).toHaveAttribute('data-can-edit', 'true');
    expect(editor).toHaveAttribute('data-collab-role', 'editor');
    expect(editor).not.toHaveTextContent(/read-only/);
  });

  test('keeps the document of a session that had synced, but read-only', () => {
    mockHasSynced = true;
    render(<ProjectEditorLayout {...defaultProps} />);
    const editor = screen.getByTestId('editor');
    expect(editor).toHaveAttribute('data-collab-role', 'editor');
    expect(editor).toHaveAttribute('data-can-edit', 'false');
    expect(editor).not.toHaveTextContent(/keep this page open/);
  });

  test('says that typing is not saved yet, only when there is some', () => {
    mockHasSynced = true;
    mockUnsent = 'waiting';
    render(<ProjectEditorLayout {...defaultProps} />);
    expect(screen.getByTestId('editor')).toHaveTextContent(/keep this page open/);
  });

  test('asks for the session again when the git operation moves on', () => {
    mockGit.operation = operation({});
    const { rerender } = render(<ProjectEditorLayout {...defaultProps} />);
    const whileRunning = mockRetrySignal;
    mockGit.operation = null;
    rerender(<ProjectEditorLayout {...defaultProps} />);
    expect(whileRunning).toBeTruthy();
    expect(mockRetrySignal).not.toBe(whileRunning);
  });

  test('follows what others save to the file meanwhile', async () => {
    render(<ProjectEditorLayout {...defaultProps} />);
    await screen.findByTestId('editor');
    mockGetDocumentContent.mockResolvedValue('= Saved Later');
    act(() => { for (const announce of mockContentChangedHandlers) announce({ fileNodeId: 'n1' }); });
    await waitFor(() => expect(screen.getByTestId('editor')).toHaveTextContent('= Saved Later'));
  });

  test('shows an error, never an empty editor, while the text cannot be read, and reads it again by itself', async () => {
    jest.useFakeTimers();
    try {
      mockGetDocumentContent.mockRejectedValue(new Error('network'));
      render(<ProjectEditorLayout {...defaultProps} />);
      await act(async () => { await jest.advanceTimersByTimeAsync(0); });
      expect(screen.queryByTestId('editor')).not.toBeInTheDocument();
      expect(screen.getByText(/could not be loaded/)).toBeInTheDocument();
      mockGetDocumentContent.mockResolvedValue('= Saved Content');
      await act(async () => { await jest.advanceTimersByTimeAsync(5000); });
      expect(screen.getByTestId('editor')).toHaveTextContent('= Saved Content');
    } finally {
      jest.useRealTimers();
    }
  });

  test('a file still being opened shows a placeholder, not an empty editor', () => {
    mockConnectionState = 'connecting';
    mockRefusal = null;
    render(<ProjectEditorLayout {...defaultProps} />);
    expect(screen.queryByTestId('editor')).not.toBeInTheDocument();
  });
});

const strips = () => screen.queryAllByText(/This project was deleted/);

describe('ProjectEditorLayout — a project that is deleted while it is open', () => {
  test('says so once, leads back to the projects and takes no more typing', () => {
    render(<ProjectEditorLayout {...defaultProps} />);
    expect(strips()).toHaveLength(0);
    expect(mockPresence.enabled).toBe(true);

    act(() => { mockPresence.onProjectDeleted?.(); });

    expect(strips()).toHaveLength(1);
    const strip = within(screen.getByTestId('collab-banner-refused'));
    expect(strip.getByRole('link', { name: 'Back to projects' })).toHaveAttribute('href', '/dashboard');
    expect(screen.getByTestId('editor')).toHaveAttribute('data-can-edit', 'false');
    // Presence leaves its room and does not come back.
    expect(mockPresence.enabled).toBe(false);
  });

  test('says so once when the editing session is what ended', () => {
    mockConnectionState = 'refused';
    mockRefusal = 'project-deleted';
    mockDeletedProjectId = 'p1';
    mockUnsent = 'waiting';
    render(<ProjectEditorLayout {...defaultProps} />);
    expect(strips()).toHaveLength(1);
    expect(strips()[0]).toHaveTextContent(/What you typed last was not saved/);
    // The page says it, so the editor's own banner has nothing to say.
    expect(screen.getByTestId('editor')).toHaveAttribute('data-connection', 'refused');
    expect(screen.getByTestId('editor')).toHaveAttribute('data-has-notice', 'false');
    // The text stays there to be read.
    expect(screen.getByTestId('editor')).toHaveAttribute('data-collab-role', 'editor');
    expect(mockPresence.enabled).toBe(false);
  });

  test('stays said when another file is opened, whichever connection heard of it', () => {
    mockConnectionState = 'refused';
    mockRefusal = 'project-deleted';
    mockDeletedProjectId = 'p1';
    const { rerender } = render(<ProjectEditorLayout {...defaultProps} />);
    // The next file has a session of its own, which knows nothing yet.
    mockConnectionState = 'connecting';
    mockRefusal = null;
    mockDeletedProjectId = null;
    rerender(<ProjectEditorLayout {...defaultProps} />);
    expect(strips()).toHaveLength(1);
    expect(mockPresence.enabled).toBe(false);
  });

  test('is not said of another project while the ended session is still there', () => {
    mockConnectionState = 'refused';
    mockRefusal = 'project-deleted';
    mockDeletedProjectId = 'p1';
    const { rerender } = render(<ProjectEditorLayout {...defaultProps} />);
    rerender(<ProjectEditorLayout {...defaultProps} projectId="p2" />);
    expect(strips()).toHaveLength(0);
    expect(mockPresence.enabled).toBe(true);
  });

  test('is not said of another project opened next', () => {
    const { rerender } = render(<ProjectEditorLayout {...defaultProps} />);
    act(() => { mockPresence.onProjectDeleted?.(); });
    rerender(<ProjectEditorLayout {...defaultProps} projectId="p2" />);
    expect(strips()).toHaveLength(0);
  });

  test('stops reading the saved text, and does not promise to keep trying', async () => {
    jest.useFakeTimers();
    try {
      mockConnectionState = 'refused';
      mockRefusal = 'project-deleted';
      mockDeletedProjectId = 'p1';
      mockHasSynced = false;
      mockGetDocumentContent.mockRejectedValue(new Error('Forbidden'));
      render(<ProjectEditorLayout {...defaultProps} />);
      await act(async () => { await jest.advanceTimersByTimeAsync(0); });
      const reads = mockGetDocumentContent.mock.calls.length;
      await act(async () => { await jest.advanceTimersByTimeAsync(20_000); });
      expect(mockGetDocumentContent.mock.calls.length).toBe(reads);
      expect(screen.getByText('The text of this file could not be loaded.')).toBeInTheDocument();
      expect(screen.queryByText(/keeps trying/)).not.toBeInTheDocument();
    } finally {
      jest.useRealTimers();
    }
  });
});
