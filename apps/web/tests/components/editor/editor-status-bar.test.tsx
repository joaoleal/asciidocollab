import { render, screen, fireEvent } from '@testing-library/react';
import { EditorStatusBar } from '@/components/editor/editor-status-bar';
import type { EditorSaveState } from '@/hooks/use-auto-save';

describe('EditorStatusBar', () => {
  test('renders line number, column number, total lines', () => {
    render(
      <EditorStatusBar
        line={5}
        col={10}
        totalLines={42}
        saveState="saved"
        onRetry={jest.fn()}
      />
    );
    expect(screen.getByText(/5/)).toBeInTheDocument();
    expect(screen.getByText(/10/)).toBeInTheDocument();
    expect(screen.getByText(/42/)).toBeInTheDocument();
  });

  test('says "1 line" and "1 word" for exactly one, and the plural otherwise', () => {
    const { rerender } = render(
      <EditorStatusBar line={1} col={1} totalLines={1} saveState="saved" onRetry={jest.fn()} wordCount={1} />,
    );
    expect(screen.getByTestId('editor-line-count')).toHaveTextContent(/^1 line$/);
    expect(screen.getByTestId('editor-word-count')).toHaveTextContent(/^1 word$/);

    rerender(<EditorStatusBar line={1} col={1} totalLines={2} saveState="saved" onRetry={jest.fn()} wordCount={0} />);
    expect(screen.getByTestId('editor-line-count')).toHaveTextContent(/^2 lines$/);
    expect(screen.getByTestId('editor-word-count')).toHaveTextContent(/^0 words$/);
  });

  test('shows no word count or reading time when none is given, as for a file that is not prose', () => {
    render(<EditorStatusBar line={1} col={1} totalLines={3} saveState="saved" onRetry={jest.fn()} />);
    expect(screen.queryByTestId('editor-word-count')).toBeNull();
    expect(screen.queryByTestId('editor-reading-time')).toBeNull();
  });

  const saveStates: Array<{ state: EditorSaveState; text: string }> = [
    { state: 'saved',   text: 'Saved' },
    { state: 'saving',  text: 'Saving' },
    { state: 'unsaved', text: 'Unsaved' },
    { state: 'error',   text: 'Error' },
    { state: 'held',    text: 'Not saved yet: git is changing the files' },
  ];

  test.each(saveStates)(
    'renders save state badge with correct text for "$state"',
    ({ state, text }) => {
      render(
        <EditorStatusBar
          line={1}
          col={1}
          totalLines={10}
          saveState={state}
          onRetry={jest.fn()}
        />
      );
      expect(screen.getByText(new RegExp(text, 'i'))).toBeInTheDocument();
    }
  );

  test('"error" state shows a retry button', () => {
    const onRetry = jest.fn();
    render(
      <EditorStatusBar
        line={1}
        col={1}
        totalLines={10}
        saveState="error"
        onRetry={onRetry}
      />
    );
    const retryButton = screen.getByRole('button', { name: /retry/i });
    expect(retryButton).toBeInTheDocument();
    fireEvent.click(retryButton);
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  test('says a refused save was kept as a draft because the file changed, and offers no retry that would be refused again', () => {
    render(<EditorStatusBar line={1} col={1} totalLines={10} saveState="conflict" onRetry={jest.fn()} />);

    expect(screen.getByRole('status')).toHaveTextContent('Not saved: the file changed since you opened it. Your text is kept as a draft; open the file again to restore it.');
    expect(screen.queryByRole('button', { name: /retry/i })).toBeNull();
  });
});
