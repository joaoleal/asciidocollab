import { render, screen } from '@testing-library/react';
import { EditorStatusBar } from '@/components/editor/editor-status-bar';

describe('EditorStatusBar', () => {
  test('renders line number, column number, total lines', () => {
    render(
      <EditorStatusBar
        line={5}
        col={10}
        totalLines={42}
      />
    );
    expect(screen.getByText(/5/)).toBeInTheDocument();
    expect(screen.getByText(/10/)).toBeInTheDocument();
    expect(screen.getByText(/42/)).toBeInTheDocument();
  });

  test('says "1 line" and "1 word" for exactly one, and the plural otherwise', () => {
    const { rerender } = render(
      <EditorStatusBar line={1} col={1} totalLines={1} wordCount={1} />,
    );
    expect(screen.getByTestId('editor-line-count')).toHaveTextContent(/^1 line$/);
    expect(screen.getByTestId('editor-word-count')).toHaveTextContent(/^1 word$/);

    rerender(<EditorStatusBar line={1} col={1} totalLines={2} wordCount={0} />);
    expect(screen.getByTestId('editor-line-count')).toHaveTextContent(/^2 lines$/);
    expect(screen.getByTestId('editor-word-count')).toHaveTextContent(/^0 words$/);
  });

  test('shows no word count or reading time when none is given, as for a file that is not prose', () => {
    render(<EditorStatusBar line={1} col={1} totalLines={3} />);
    expect(screen.queryByTestId('editor-word-count')).toBeNull();
    expect(screen.queryByTestId('editor-reading-time')).toBeNull();
  });

  test('says "Saved" when there is no typing the server lacks', () => {
    render(<EditorStatusBar line={1} col={1} totalLines={10} />);
    expect(screen.getByText('Saved')).toBeInTheDocument();
  });
});
