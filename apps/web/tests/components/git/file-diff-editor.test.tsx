import { render, screen, waitFor } from '@testing-library/react';
import type { FileDiffDto } from '@asciidocollab/shared';
import { FileDiffEditor } from '@/components/git/file-diff-editor';

function fileDiff(overrides: Partial<FileDiffDto> = {}): FileDiffDto {
  return {
    path: 'guide.adoc',
    status: 'modified',
    oldContent: '= Guide\n\nThe old wording.\n',
    newContent: '= Guide\n\nThe new wording.\n',
    isBinary: false,
    tooLarge: false,
    ...overrides,
  };
}

const LONG_OLD = Array.from({ length: 60 }, (_, index) => `Line ${index + 1}.`).join('\n');
const LONG_NEW = LONG_OLD.replace('Line 2.', 'Line two.');

describe('FileDiffEditor', () => {
  test('shows the two versions side by side in one synchronized scroll container', async () => {
    const { container } = render(<FileDiffEditor diff={fileDiff()} mode="split" />);

    await waitFor(() => expect(container.querySelector('.cm-mergeView')).not.toBeNull());
    const editors = container.querySelectorAll('.cm-mergeView .cm-editor');
    expect(editors).toHaveLength(2);
    expect(editors[0].textContent).toContain('The old wording.');
    expect(editors[1].textContent).toContain('The new wording.');
    // Both sides mark the words that changed, not just the lines.
    expect(container.querySelector('.cm-changedText')).not.toBeNull();
  });

  test('shows the change in one pane, the removed words inline beside the added ones', async () => {
    const { container } = render(<FileDiffEditor diff={fileDiff()} mode="unified" />);

    await waitFor(() => expect(container.querySelector('.cm-editor')).not.toBeNull());
    expect(container.querySelector('.cm-mergeView')).toBeNull();
    // A change confined to one word is drawn within its line: the removed word, then the added one.
    const changedLine = [...container.querySelectorAll('.cm-line')].find((line) => line.textContent?.includes('wording'));
    expect(changedLine?.textContent).toBe('The oldnew wording.');
    expect(changedLine?.querySelector('.cm-deletedText')?.textContent).toBe('old');
    expect(changedLine?.querySelector('.cm-changedText')?.textContent).toBe('new');
  });

  test('joins each change to its counterpart with a ribbon between the two panes', async () => {
    const { container } = render(
      <FileDiffEditor
        diff={fileDiff({ oldContent: 'one\ntwo\nthree\nfour\nfive\n', newContent: 'ONE\ntwo\nfour\nfive\nsix\n' })}
        mode="split"
      />,
    );

    const gutter = await screen.findByTestId('merge-connectors-left');
    const panes = container.querySelectorAll('.cm-mergeViewEditor');
    expect(panes[0].compareDocumentPosition(gutter) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(panes[1].compareDocumentPosition(gutter) & Node.DOCUMENT_POSITION_PRECEDING).toBeTruthy();
    const tones = [...gutter.querySelectorAll('path[data-hunk]')].map((path) => path.getAttribute('class')?.trim());
    expect(tones).toEqual([
      'merge-connector merge-connector-tone-changed',
      'merge-connector merge-connector-tone-removed',
      'merge-connector merge-connector-tone-added',
    ]);
  });

  test.each(['split', 'unified'] as const)('marks whole words, and wraps long lines (%s)', async (mode) => {
    const { container } = render(
      <FileDiffEditor
        diff={fileDiff({ oldContent: 'Pick the colour today.\n', newContent: 'Pick the colours today.\n' })}
        mode={mode}
      />,
    );

    await waitFor(() => expect(container.querySelector('.cm-changedText')).not.toBeNull());
    const added = [...container.querySelectorAll('.cm-merge-b .cm-changedText')].map((element) => element.textContent);
    expect(added).toEqual(['colours']);
    for (const content of container.querySelectorAll('.cm-content')) expect(content).toHaveClass('cm-lineWrapping');
  });

  test('is read-only on both sides', async () => {
    const { container } = render(<FileDiffEditor diff={fileDiff()} mode="split" />);

    await waitFor(() => expect(container.querySelectorAll('.cm-content')).toHaveLength(2));
    for (const content of container.querySelectorAll('.cm-content')) {
      expect(content.getAttribute('contenteditable')).toBe('false');
    }
  });

  test('highlights the file as AsciiDoc', async () => {
    const { container } = render(
      <FileDiffEditor diff={fileDiff({ oldContent: '= Old title\n', newContent: '= New title\n' })} mode="split" />,
    );

    await waitFor(() => expect(container.querySelector('.cm-mergeView')).not.toBeNull());
    // The editor's heading ramp marks a level-0 title line.
    await waitFor(() => expect(container.querySelector('[class*="cm-ad-h"]')).not.toBeNull());
  });

  test('collapses long unchanged stretches', async () => {
    const { container } = render(
      <FileDiffEditor diff={fileDiff({ oldContent: LONG_OLD, newContent: LONG_NEW })} mode="unified" />,
    );

    await waitFor(() => expect(container.querySelector('.cm-collapsedLines')).not.toBeNull());
  });

  test('reveals and marks the focused line even inside a collapsed stretch', async () => {
    const { container } = render(
      <FileDiffEditor
        diff={fileDiff({ oldContent: LONG_OLD, newContent: LONG_NEW })}
        mode="split"
        focus={{ lineNumber: 1, lineText: 'Line 45.' }}
      />,
    );

    await waitFor(() => expect(container.querySelector('.cm-diff-focus-line')).not.toBeNull());
    expect(container.querySelector('.cm-diff-focus-line')?.textContent).toBe('Line 45.');
  });

  test('shows a placeholder instead of a diff for a binary file', () => {
    const { container } = render(
      <FileDiffEditor diff={fileDiff({ path: 'logo.png', isBinary: true, oldContent: '', newContent: '' })} mode="split" />,
    );

    expect(screen.getByText(/binary file/i)).toBeInTheDocument();
    expect(container.querySelector('.cm-editor')).toBeNull();
  });

  test('shows a placeholder instead of a diff for a file over the size limit', () => {
    render(<FileDiffEditor diff={fileDiff({ tooLarge: true, oldContent: '', newContent: '' })} mode="unified" />);

    expect(screen.getByText(/too large/i)).toBeInTheDocument();
  });

  test('says so when a renamed file kept its contents', async () => {
    render(
      <FileDiffEditor
        diff={fileDiff({ status: 'renamed', oldPath: 'old.adoc', oldContent: 'same', newContent: 'same' })}
        mode="split"
      />,
    );

    expect(await screen.findByText(/contents are unchanged/i)).toBeInTheDocument();
  });

  test('rebuilds the view when the layout switches', async () => {
    const { container, rerender } = render(<FileDiffEditor diff={fileDiff()} mode="split" />);
    await waitFor(() => expect(container.querySelector('.cm-mergeView')).not.toBeNull());

    rerender(<FileDiffEditor diff={fileDiff()} mode="unified" />);

    await waitFor(() => expect(container.querySelector('.cm-mergeView')).toBeNull());
    expect(container.querySelectorAll('.cm-editor')).toHaveLength(1);
  });

  test('shows a file of an unknown type as plain text', async () => {
    const { container } = render(
      <FileDiffEditor diff={fileDiff({ path: 'notes.unknownext', oldContent: 'a', newContent: 'b' })} mode="split" />,
    );

    await waitFor(() => expect(container.querySelectorAll('.cm-mergeView .cm-editor')).toHaveLength(2));
  });
});
