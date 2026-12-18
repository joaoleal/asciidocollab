import {
  buildFileMacro,
  macroFromDropPayload,
  padBlockMacro,
  macroPathRange,
} from '@/lib/codemirror/asciidoc-file-drop';

describe('buildFileMacro', () => {
  it('escapes a bracket in the name, which would end the macro target', () => {
    expect(buildFileMacro('shots/shot [1].png')).toEqual({ ok: true, macro: 'image::shots/shot %5B1].png[shot [1]]' });
    expect(buildFileMacro('notes [draft].adoc')).toEqual({ ok: true, macro: 'include::notes %5Bdraft].adoc[]' });
  });

  it('writes a name that starts like a URI scheme from the current folder, so Asciidoctor reads a path', () => {
    expect(buildFileMacro('fig:1.png')).toEqual({ ok: true, macro: 'image::./fig:1.png[fig:1]' });
    expect(buildFileMacro('ch:one.adoc')).toEqual({ ok: true, macro: 'include::./ch:one.adoc[]' });
    expect(buildFileMacro('pics/fig:1.png')).toEqual({ ok: true, macro: 'image::pics/fig:1.png[fig:1]' });
  });

  it('escapes in an image target the quote and angle brackets the HTML address cannot hold', () => {
    expect(buildFileMacro('the "best" shot.png')).toEqual({ ok: true, macro: 'image::the %22best%22 shot.png[the "best" shot]' });
  });

  it('builds an image:: macro for images, with the filename stem as alt', () => {
    expect(buildFileMacro('New Folder/pic.png')).toEqual({ ok: true, macro: 'image::New Folder/pic.png[pic]' });
  });

  it('builds an include:: macro for non-images', () => {
    expect(buildFileMacro('chapters/intro.adoc')).toEqual({ ok: true, macro: 'include::chapters/intro.adoc[]' });
  });

  it('handles a bare filename with no directory', () => {
    expect(buildFileMacro('diagram.svg')).toEqual({ ok: true, macro: 'image::diagram.svg[diagram]' });
  });

  it('handles a path with no extension (treated as include)', () => {
    expect(buildFileMacro('Makefile')).toEqual({ ok: true, macro: 'include::Makefile[]' });
  });

  it('relativizes the target to the authoring file so a same-folder include omits the folder', () => {
    expect(buildFileMacro('New Folder/new-document.adoc', 'New Folder/new-document-2.adoc')).toEqual(
      { ok: true, macro: 'include::new-document.adoc[]' },
    );
  });

  it('writes an image target as a project-root-relative path (independent of the authoring file)', () => {
    expect(buildFileMacro('assets/pic.png', 'chapters/intro.adoc')).toEqual({ ok: true, macro: 'image::assets/pic.png[pic]' });
  });

  it('authors an image target relative to imagesdir when it is defined', () => {
    const attributes = new Map([['imagesdir', 'assets']]);
    expect(buildFileMacro('assets/pic.png', 'chapters/intro.adoc', attributes)).toEqual({ ok: true, macro: 'image::pic.png[pic]' });
  });
});

describe('buildFileMacro for a name no reference can hold', () => {
  it('gives no macro and says why for a name holding an escape', () => {
    expect(buildFileMacro('shots/a%20b.png')).toEqual({
      ok: false,
      message: 'No document can refer to shots/a%20b.png: a name holding "%" followed by two hexadecimal digits (such as "%20") is read as an escaped character, so a reference cannot name it.',
    });
  });

  it('gives no macro for an include whose name ends in a space', () => {
    expect(buildFileMacro('notes ', 'book.adoc')).toEqual({
      ok: false,
      message: 'No document can refer to notes : a reference drops the space at the start or end of a name, so it cannot name this one.',
    });
  });
});

describe('macroFromDropPayload', () => {
  it('returns a macro for a valid payload', () => {
    expect(macroFromDropPayload(JSON.stringify({ path: 'a/b.png' }))).toEqual({ ok: true, macro: 'image::a/b.png[b]' });
  });

  it('returns null for invalid JSON', () => {
    expect(macroFromDropPayload('not json')).toBeNull();
  });

  it('returns null when the payload has no path', () => {
    expect(macroFromDropPayload(JSON.stringify({ other: 1 }))).toBeNull();
  });

  it('returns null when path is empty', () => {
    expect(macroFromDropPayload(JSON.stringify({ path: '' }))).toBeNull();
  });

  it('returns null when path is not a string', () => {
    expect(macroFromDropPayload(JSON.stringify({ path: 42 }))).toBeNull();
  });

  it('relativizes the dropped target against the authoring file path', () => {
    expect(
      macroFromDropPayload(JSON.stringify({ path: 'New Folder/new-document.adoc' }), 'New Folder/new-document-2.adoc'),
    ).toEqual({ ok: true, macro: 'include::new-document.adoc[]' });
  });
});

describe('padBlockMacro', () => {
  it('adds no padding at the document edges (null neighbours)', () => {
    expect(padBlockMacro('M', null, null)).toBe('M');
  });

  it('adds no padding when already on its own line', () => {
    expect(padBlockMacro('M', '\n', '\n')).toBe('M');
  });

  it('adds a leading newline when preceded by text', () => {
    expect(padBlockMacro('M', 'x', '\n')).toBe('\nM');
  });

  it('adds a trailing newline when followed by text', () => {
    expect(padBlockMacro('M', '\n', 'x')).toBe('M\n');
  });

  it('pads both sides when wedged between text', () => {
    expect(padBlockMacro('M', 'a', 'b')).toBe('\nM\n');
  });
});

describe('macroPathRange', () => {
  it('finds the path span of a block include::', () => {
    const line = 'include::chapters/intro.adoc[]';
    const range = macroPathRange(line);
    expect(range).not.toBeNull();
    expect(line.slice(range!.start, range!.end)).toBe('chapters/intro.adoc');
  });

  it('finds the path span of a block image::', () => {
    const line = 'image::New Folder/pic.png[alt]';
    const range = macroPathRange(line);
    expect(line.slice(range!.start, range!.end)).toBe('New Folder/pic.png');
  });

  it('finds the path span of an inline image:', () => {
    const line = 'see image:icon.png[icon] here';
    const range = macroPathRange(line);
    expect(line.slice(range!.start, range!.end)).toBe('icon.png');
  });

  it('returns null for a line with no macro', () => {
    expect(macroPathRange('just some prose')).toBeNull();
  });
});
