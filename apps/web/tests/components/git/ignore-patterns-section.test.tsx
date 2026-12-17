import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { IgnorePatternsSection } from '@/components/git/ignore-patterns-section';
import { API_BASE_URL } from '@/lib/api/base-url';

const fetchMock = jest.fn();

const ENDPOINT = `${API_BASE_URL}/api/projects/proj-1/git-ignore-patterns`;

/** Answers one request with a successful JSON body. */
function answerOnce(gitIgnorePatterns: string | null): void {
  fetchMock.mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ data: { gitIgnorePatterns } }) });
}

/** Answers one request with an HTTP error carrying the API's error envelope. */
function refuseOnce(status: number, message: string): void {
  fetchMock.mockResolvedValueOnce({
    ok: false,
    status,
    json: async () => ({ error: { code: 'ERROR', message } }),
  });
}

/** The field holding the patterns, once the saved ones have been read. */
async function patternsField(): Promise<HTMLElement> {
  return screen.findByLabelText('Ignored files');
}

beforeEach(() => {
  fetchMock.mockReset();
  globalThis.fetch = fetchMock;
});

describe('IgnorePatternsSection', () => {
  describe('reading the saved patterns', () => {
    test('shows the saved patterns in the field', async () => {
      answerOnce('build/\n*.log');

      render(<IgnorePatternsSection projectId="proj-1" />);

      expect(await patternsField()).toHaveValue('build/\n*.log');
      expect(fetchMock).toHaveBeenCalledWith(ENDPOINT, expect.objectContaining({ credentials: 'include' }));
    });

    test('shows an empty field when the project has none', async () => {
      answerOnce(null);

      render(<IgnorePatternsSection projectId="proj-1" />);

      expect(await patternsField()).toHaveValue('');
    });

    test('an HTTP error says the patterns could not be loaded instead of staying on loading', async () => {
      refuseOnce(500, 'boom');

      render(<IgnorePatternsSection projectId="proj-1" />);

      expect(await screen.findByRole('alert')).toHaveTextContent("Couldn't load the ignore patterns.");
      expect(screen.queryByText('Loading ignore patterns…')).not.toBeInTheDocument();
    });

    test('a network failure says so too, and trying again reads them', async () => {
      fetchMock.mockRejectedValueOnce(new Error('offline'));
      answerOnce('dist/');

      render(<IgnorePatternsSection projectId="proj-1" />);
      expect(await screen.findByRole('alert')).toHaveTextContent("Couldn't load the ignore patterns.");
      expect(screen.queryByText('Loading ignore patterns…')).not.toBeInTheDocument();

      fireEvent.click(screen.getByRole('button', { name: 'Try again' }));

      expect(await patternsField()).toHaveValue('dist/');
    });
  });

  describe('saving', () => {
    test('nothing can be saved until the text changes', async () => {
      answerOnce('build/');

      render(<IgnorePatternsSection projectId="proj-1" />);
      await patternsField();

      expect(screen.getByRole('button', { name: /save ignore patterns/i })).toHaveAttribute('aria-disabled', 'true');
    });

    test('sends the text and shows what the server stored', async () => {
      answerOnce(null);
      answerOnce('build/\n*.log');

      render(<IgnorePatternsSection projectId="proj-1" />);
      fireEvent.change(await patternsField(), { target: { value: '  build/\n*.log  ' } });
      fireEvent.click(screen.getByRole('button', { name: /save ignore patterns/i }));

      expect(await screen.findByRole('status')).toHaveTextContent('Ignore patterns saved.');
      expect(await patternsField()).toHaveValue('build/\n*.log');
      const [url, init] = fetchMock.mock.calls[1];
      expect(url).toBe(ENDPOINT);
      expect(init).toMatchObject({ method: 'PUT', body: JSON.stringify({ gitIgnorePatterns: '  build/\n*.log  ' }) });
    });

    test('clearing the field removes the patterns', async () => {
      answerOnce('build/');
      answerOnce(null);

      render(<IgnorePatternsSection projectId="proj-1" />);
      fireEvent.change(await patternsField(), { target: { value: '   ' } });
      fireEvent.click(screen.getByRole('button', { name: /save ignore patterns/i }));

      expect(await screen.findByRole('status')).toHaveTextContent('Ignore patterns saved.');
      expect(fetchMock.mock.calls[1][1]).toMatchObject({ body: JSON.stringify({ gitIgnorePatterns: null }) });
      expect(await patternsField()).toHaveValue('');
    });

    test('a refused save shows the server reason and keeps the text', async () => {
      answerOnce(null);
      refuseOnce(400, 'gitIgnorePatterns must not exceed 20000 characters');

      render(<IgnorePatternsSection projectId="proj-1" />);
      fireEvent.change(await patternsField(), { target: { value: 'too long' } });
      fireEvent.click(screen.getByRole('button', { name: /save ignore patterns/i }));

      expect(await screen.findByRole('alert')).toHaveTextContent('gitIgnorePatterns must not exceed 20000 characters');
      expect(await patternsField()).toHaveValue('too long');
      expect(screen.getByRole('button', { name: /save ignore patterns/i })).not.toHaveAttribute('aria-disabled', 'true');
    });

    test('any other HTTP error says the save failed', async () => {
      answerOnce(null);
      refuseOnce(500, 'internal detail');

      render(<IgnorePatternsSection projectId="proj-1" />);
      fireEvent.change(await patternsField(), { target: { value: 'build/' } });
      fireEvent.click(screen.getByRole('button', { name: /save ignore patterns/i }));

      expect(await screen.findByRole('alert')).toHaveTextContent('The ignore patterns could not be saved. Try again.');
    });

    test('a network failure says the save failed', async () => {
      answerOnce(null);
      fetchMock.mockRejectedValueOnce(new Error('offline'));

      render(<IgnorePatternsSection projectId="proj-1" />);
      fireEvent.change(await patternsField(), { target: { value: 'build/' } });
      fireEvent.click(screen.getByRole('button', { name: /save ignore patterns/i }));

      expect(await screen.findByRole('alert')).toHaveTextContent('The ignore patterns could not be saved. Try again.');
      expect(await patternsField()).toHaveValue('build/');
    });
  });

  describe('unsaved text', () => {
    test('is reported while the field differs from what is saved, and cleared by saving', async () => {
      answerOnce('build/');
      answerOnce('build/\n*.log');
      const onDirtyChange = jest.fn();

      render(<IgnorePatternsSection projectId="proj-1" onDirtyChange={onDirtyChange} />);
      fireEvent.change(await patternsField(), { target: { value: 'build/\n*.log' } });
      await waitFor(() => expect(onDirtyChange).toHaveBeenLastCalledWith(true));

      fireEvent.click(screen.getByRole('button', { name: /save ignore patterns/i }));

      await waitFor(() => expect(onDirtyChange).toHaveBeenLastCalledWith(false));
    });
  });
});
