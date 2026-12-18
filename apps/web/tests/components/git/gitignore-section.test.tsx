import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { GitignoreSection } from '@/components/git/gitignore-section';
import { readLastSelection } from '@/hooks/use-last-selection';
import { API_BASE_URL } from '@/lib/api/base-url';

const PROJECT_ID = '550e8400-e29b-41d4-a716-446655440001';
const USER_ID = '550e8400-e29b-41d4-a716-446655440002';
const ROOT_ID = '550e8400-e29b-41d4-a716-446655440003';
const GITIGNORE_ID = '550e8400-e29b-41d4-a716-446655440004';

const mockFetch = jest.fn();

/** A project root holding `children`, as `GET /projects/:id/files` answers. */
function rootWith(children: Array<{ id: string; name: string; type: 'file' | 'folder' }>) {
  return {
    id: ROOT_ID,
    name: 'root',
    type: 'folder',
    path: '/',
    parentId: null,
    children: children.map((child) => ({ ...child, path: `/${child.name}`, parentId: ROOT_ID, children: [] })),
  };
}

function ok(body: unknown) {
  return { ok: true, status: 200, json: async () => body };
}

function renderSection() {
  const onOpenEditor = jest.fn();
  render(<GitignoreSection projectId={PROJECT_ID} userId={USER_ID} onOpenEditor={onOpenEditor} />);
  return { onOpenEditor };
}

const openButton = () => screen.getByRole('button', { name: 'Open .gitignore' });

beforeEach(() => {
  mockFetch.mockReset();
  globalThis.fetch = mockFetch;
  localStorage.clear();
});

describe('GitignoreSection', () => {
  it('says in one line what the file does', () => {
    renderSection();

    expect(screen.getByText(/never committed/)).toHaveTextContent(".gitignore");
    expect(openButton()).toBeEnabled();
  });

  it('opens the project’s existing .gitignore in the editor, creating nothing', async () => {
    mockFetch.mockResolvedValueOnce(
      ok(rootWith([{ id: 'other', name: 'guide.adoc', type: 'file' }, { id: GITIGNORE_ID, name: '.gitignore', type: 'file' }])),
    );
    const { onOpenEditor } = renderSection();

    fireEvent.click(openButton());

    await waitFor(() => expect(onOpenEditor).toHaveBeenCalledTimes(1));
    expect(mockFetch).toHaveBeenCalledTimes(1);
    expect(readLastSelection(USER_ID, PROJECT_ID)).toEqual({
      nodeId: GITIGNORE_ID,
      nodeName: '.gitignore',
      nodeType: 'file',
      path: '/.gitignore',
    });
  });

  it('creates an empty .gitignore at the project’s root when there is none, then opens it', async () => {
    mockFetch
      .mockResolvedValueOnce(ok(rootWith([{ id: 'docs', name: '.gitignore', type: 'folder' }])))
      .mockResolvedValueOnce(ok({ fileNodeId: GITIGNORE_ID, path: '/.gitignore' }));
    const { onOpenEditor } = renderSection();

    fireEvent.click(openButton());

    await waitFor(() => expect(onOpenEditor).toHaveBeenCalledTimes(1));
    const [url, init] = mockFetch.mock.calls[1];
    expect(url).toBe(`${API_BASE_URL}/projects/${PROJECT_ID}/files`);
    expect(init.method).toBe('POST');
    expect(JSON.parse(init.body)).toEqual({ type: 'file', parentId: ROOT_ID, name: '.gitignore', mimeType: 'text/plain' });
    expect(readLastSelection(USER_ID, PROJECT_ID)?.nodeId).toBe(GITIGNORE_ID);
  });

  it('says so, and stays on the page ready to try again, when the server refuses', async () => {
    mockFetch.mockResolvedValueOnce({ ok: false, status: 500, json: async () => ({}) });
    const { onOpenEditor } = renderSection();

    fireEvent.click(openButton());

    expect(await screen.findByRole('alert')).toHaveTextContent("Couldn't open the .gitignore");
    expect(openButton()).toBeEnabled();
    expect(onOpenEditor).not.toHaveBeenCalled();
  });

  it('explains a .gitignore on disk that the file tree does not hold', async () => {
    mockFetch
      .mockResolvedValueOnce(ok(rootWith([])))
      .mockResolvedValueOnce({ ok: false, status: 409, json: async () => ({ error: { code: 'CONFLICT', message: 'exists' } }) });
    const { onOpenEditor } = renderSection();

    fireEvent.click(openButton());

    expect(await screen.findByRole('alert')).toHaveTextContent('not in the file tree');
    expect(onOpenEditor).not.toHaveBeenCalled();
  });

  it('says so when the request never reaches the server', async () => {
    mockFetch.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    const { onOpenEditor } = renderSection();

    fireEvent.click(openButton());

    expect(await screen.findByRole('alert')).toHaveTextContent("Couldn't open the .gitignore");
    expect(openButton()).toBeEnabled();
    expect(onOpenEditor).not.toHaveBeenCalled();
  });
});
