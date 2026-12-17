import * as Y from 'yjs';
import { applyLineBreakRepair, assessLineBreakDamage } from '../src/line-break-damage';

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
