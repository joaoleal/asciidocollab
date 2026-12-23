import * as Y from 'yjs';
import { keepBoth, takeInFile } from '../src/file-take-in';
import { rememberFileBytes } from '../src/file-digest';

/** Applies edits given last one first, as `keepBoth` gives them. */
function applied(text: string, edits: ReturnType<typeof keepBoth>): string {
  return edits.reduce((result, { from, to, insert }) => result.slice(0, from) + insert + result.slice(to), text);
}

describe('keepBoth', () => {
  it('adds the other text\'s lines behind the ones they would replace, removing none', () => {
    const live = 'Title\nMine.\nEnd\n';
    expect(applied(live, keepBoth(live, 'Title\nTheirs.\nEnd\n'))).toBe('Title\nMine.\nTheirs.\nEnd\n');
  });

  it('keeps a line the other text removed', () => {
    const live = 'One\nTwo\n';
    expect(applied(live, keepBoth(live, 'One\n'))).toBe('One\nTwo\n');
  });

  it('starts a new line for lines added behind a last line that has no line break', () => {
    expect(applied('Mine.', keepBoth('Mine.', 'Theirs.'))).toBe('Mine.\nTheirs.');
  });
});

describe('takeInFile', () => {
  it('carries the file\'s change over onto what the document typed since it last saw the file', () => {
    const document = new Y.Doc();
    const text = document.getText('codemirror');
    text.insert(0, 'Hello\nWorld\n');
    rememberFileBytes(document, Buffer.from('Hello\r\nWorld\r\n'));
    text.insert(0, 'Typed. ');

    expect(takeInFile(document, Buffer.from('Hello\r\nEveryone\r\n'))).toBe('carried-over');
    expect(text.toString()).toBe('Typed. Hello\nEveryone\n');
  });

  it('keeps both texts for a document whose starting point is lost', () => {
    const document = new Y.Doc();
    document.getText('codemirror').insert(0, 'Mine.\n');

    expect(takeInFile(document, Buffer.from('Theirs.\n'))).toBe('kept-both');
    expect(document.getText('codemirror').toString()).toBe('Mine.\nTheirs.\n');
  });
});
