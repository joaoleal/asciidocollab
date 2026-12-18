import * as Y from 'yjs';
import { applyLineBreakRepair, assessLineBreakDamage, assessLostWindowsLineBreaks } from '../src/line-break-damage';

const FILE = 'one\r\ntwo\r\nthree\r\n';

/** The shared document as the server put the file in, and an editor's copy of it. */
function seeded(file = FILE) {
  const server = new Y.Doc();
  server.getText('codemirror').insert(0, file);
  return server;
}

/** An editor of 58e05bd8 on `server`: it applies its own positions to the shared text unchanged. */
function oldEditor(server: Y.Doc) {
  const editor = new Y.Doc();
  Y.applyUpdate(editor, Y.encodeStateAsUpdate(server));
  const text = editor.getText('codemirror');
  return {
    text,
    shown: () => text.toString().split(/\r\n?|\n/).join('\n'),
    sync: () => Y.applyUpdate(server, Y.encodeStateAsUpdate(editor, Y.encodeStateVector(server))),
  };
}

/** The document as the new server loads it. */
function loaded(server: Y.Doc, gc = true): Y.Doc {
  const document = new Y.Doc({ gc });
  Y.applyUpdate(document, Y.encodeStateAsUpdate(server));
  return document;
}

describe('what the saved state proves about edits made while Windows line breaks were miscounted', () => {
  it('finds nothing wrong in a document nobody edited', () => {
    expect(assessLineBreakDamage(loaded(seeded()))).toEqual({ kind: 'intact' });
  });

  it('finds nothing wrong in typing ahead of the first Windows line break', () => {
    const server = seeded();
    const editor = oldEditor(server);
    for (const [index, key] of [...'zero '].entries()) editor.text.insert(index, key);
    editor.sync();

    expect(assessLineBreakDamage(loaded(server))).toEqual({ kind: 'intact' });
  });

  it('places a single character typed after a line break, even one that landed inside a Windows line break', () => {
    const server = seeded();
    const editor = oldEditor(server);
    // The editor's offset 4 is the start of "two"; in the shared text it falls between \r and \n.
    editor.text.insert(editor.shown().indexOf('two'), 'X');
    editor.sync();
    const document = loaded(server);

    const assessment = assessLineBreakDamage(document);
    expect(assessment).toEqual({ kind: 'repairable', repair: { from: 4, text: 'X', to: 5 }, firstOpened: FILE });
    if (assessment.kind !== 'repairable') return;
    applyLineBreakRepair(document, assessment.repair);
    expect(document.getText('codemirror').toString()).toBe('one\r\nXtwo\r\nthree\r\n');
  });

  it('cannot place a word, which may have been typed in two goes around a rebuilt editor', () => {
    const server = seeded();
    const editor = oldEditor(server);
    const at = editor.shown().indexOf('three');
    for (const [index, key] of [...'new '].entries()) editor.text.insert(at + index, key);
    editor.sync();

    expect(assessLineBreakDamage(loaded(server))).toEqual({ kind: 'uncertain', firstOpened: FILE });
  });

  it('cannot place anything once something was deleted, and loses what garbage collection dropped', () => {
    const server = seeded();
    const editor = oldEditor(server);
    editor.text.delete(0, 2);
    editor.text.insert(editor.shown().indexOf('three'), 'X');
    editor.sync();

    expect(assessLineBreakDamage(loaded(server))).toEqual({ kind: 'uncertain', firstOpened: null });
  });

  it('still knows the first text when the deleted characters were kept', () => {
    const server = new Y.Doc({ gc: false });
    server.getText('codemirror').insert(0, FILE);
    const editor = new Y.Doc({ gc: false });
    Y.applyUpdate(editor, Y.encodeStateAsUpdate(server));
    editor.getText('codemirror').delete(0, 2);
    Y.applyUpdate(server, Y.encodeStateAsUpdate(editor, Y.encodeStateVector(server)));

    expect(assessLineBreakDamage(loaded(server, false))).toEqual({ kind: 'uncertain', firstOpened: FILE });
  });

  it('cannot place the typing of two editors, whose order the saved state does not keep', () => {
    const server = seeded();
    const first = oldEditor(server);
    const second = oldEditor(server);
    first.text.insert(first.shown().indexOf('two'), 'A');
    second.text.insert(second.shown().indexOf('three'), 'B');
    first.sync();
    second.sync();

    expect(assessLineBreakDamage(loaded(server))).toEqual({ kind: 'uncertain', firstOpened: FILE });
  });

  it('cannot place a character typed after an earlier misplaced one', () => {
    const server = seeded();
    const editor = oldEditor(server);
    editor.text.insert(editor.shown().indexOf('three'), 'A');
    editor.text.insert(editor.shown().indexOf('two'), 'B');
    editor.sync();

    expect(assessLineBreakDamage(loaded(server))).toEqual({ kind: 'uncertain', firstOpened: FILE });
  });
});

describe('what the saved state shows once editors that miscounted Windows line breaks deleted every carriage return', () => {
  it('suspects a text whose every remaining line break of the file comes after a deleted character', () => {
    const server = seeded('bb\r\n');
    const editor = oldEditor(server);
    // The editor meant to join the line with the next one; it deleted the \r, then typed between the b's.
    editor.text.delete(2, 1);
    editor.text.insert(1, 'Y');
    editor.sync();
    const document = loaded(server);

    expect(document.getText('codemirror').toString()).toBe('bYb\n');
    expect(assessLostWindowsLineBreaks(document)).toEqual({ kind: 'uncertain', firstOpened: null });
  });

  it.each([
    ['bb\r\n', 2, 1, 'YYYY', 'bYYYYb\n'],
    ['= Title\r\n', 7, 7, ' a longer sentence typed after', '= Title a longer sentence typed after\n'],
  ])('suspects %j however much was typed after its carriage return was deleted', (file, carriageReturn, at, typed, saved) => {
    const server = seeded(file);
    const editor = oldEditor(server);
    editor.text.delete(carriageReturn, 1);
    // Typed one key at a time at one cursor: each piece follows the last, as the file's own text does.
    for (const [offset, key] of [...typed].entries()) editor.text.insert(at + offset, key);
    editor.sync();
    const document = loaded(server);

    expect(document.getText('codemirror').toString()).toBe(saved);
    expect(assessLostWindowsLineBreaks(document)).toEqual({ kind: 'uncertain', firstOpened: null });
  });

  it('does not take what an editor typed for the file, however much it typed', () => {
    const server = seeded('ab\n');
    const editor = oldEditor(server);
    // More than the file held, typed in order, with the character before its own line break deleted.
    for (const [offset, key] of [...'hello\nworld'].entries()) editor.text.insert(3 + offset, key);
    editor.text.delete(7, 1);
    editor.sync();
    const document = loaded(server);

    expect(document.getText('codemirror').toString()).toBe('ab\nhell\nworld');
    expect(assessLostWindowsLineBreaks(document)).toEqual({ kind: 'intact' });
  });

  it('still knows the first text when the deleted characters were kept', () => {
    const server = new Y.Doc({ gc: false });
    server.getText('codemirror').insert(0, 'a\r\nb\r\n');
    const editor = new Y.Doc({ gc: false });
    Y.applyUpdate(editor, Y.encodeStateAsUpdate(server));
    editor.getText('codemirror').delete(4, 1);
    editor.getText('codemirror').delete(1, 1);
    Y.applyUpdate(server, Y.encodeStateAsUpdate(editor, Y.encodeStateVector(server)));

    expect(assessLostWindowsLineBreaks(loaded(server, false))).toEqual({ kind: 'uncertain', firstOpened: 'a\r\nb\r\n' });
  });

  it.each([
    ['an empty line of the file is still there', 'title\n\nbody\n', (text: Y.Text) => text.delete(4, 1)],
    ['a line kept its last character', 'one\ntwo\n', (text: Y.Text) => text.delete(2, 1)],
    ['the file starts with a line break', '\nab\n', (text: Y.Text) => text.delete(2, 1)],
    ['nothing was deleted', 'one\ntwo\n', (text: Y.Text) => text.insert(2, 'X')],
  ])('finds nothing to suspect in a file with Unix line breaks when %s', (_case, file, change) => {
    const server = seeded(file);
    const editor = oldEditor(server);
    change(editor.text);
    editor.sync();

    expect(assessLostWindowsLineBreaks(loaded(server))).toEqual({ kind: 'intact' });
  });
});
