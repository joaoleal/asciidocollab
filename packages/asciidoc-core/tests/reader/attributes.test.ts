import { eventsOf, read, shownTextsOf, titlesOf, type Surroundings } from './reading';

const valueAfter = (text: string, name = 'x', attributes?: Record<string, string>): string | undefined => read(text, { attributes }).attributes.get(name);

/** The attributes the text below an entry in the body sees. */
const shownBelow = (entry: string): ReadonlyMap<string, string> => read(`a\n\n${entry}\n\nb`, { attributes: { notitle: '' } }).shownAttributes;

const BACKSLASH = '\\';

/** The title below a condition, where it is met. */
const asked = (condition: string, surroundings?: Surroundings): string[] => titlesOf(`${condition}\n== Yes\nendif::[]`, surroundings);

/** Which of three attributes a text sets for the text below it. */
const namesIn = (text: string, compatible = false): string[] => [...read(text, compatible ? { attributes: { 'compat-mode': '' } } : {}).shownAttributes.keys()].filter((name) => /^[xyz]$/.test(name));

describe('attribute entries', () => {
  it('set or unset an attribute, whose name is kept in small letters', () => {
    expect(eventsOf('entry', ':One: 1\n:two!:\n:!three:\n:four:').map(({ name, value }) => [name, value])).toEqual([['one', '1'], ['two', null], ['three', null], ['four', '']]);
  });

  it('are named as they are written, although two of them set an attribute with a newer name', () => {
    const text = ':Numbered: x\n:hardbreaks!:\n:!toc:\n:!a b!:';
    expect(eventsOf('entry', text).map(({ name, namePlace }) => [name, text.slice(namePlace.from, namePlace.to)])).toEqual([['numbered', 'Numbered'], ['hardbreaks', 'hardbreaks'], ['toc', 'toc'], ['ab', 'a b']]);
    expect(asked(':numbered:\n\nifdef::sectnums[]')).toEqual(['section 1 Yes']);
    expect(asked(':hardbreaks:\n\nifdef::hardbreaks-option[]')).toEqual(['section 1 Yes']);
  });

  it('may be wrapped over lines', () => {
    expect(eventsOf('entry', ':x: a \\\n  b \\\nc\n:y: d + \\\ne\n:z: f +\ng')).toMatchObject([
      { name: 'x', value: 'a b c', place: { line: 1 }, end: { line: 3, to: 15 } }, { name: 'y', value: 'd +\ne' }, { name: 'z', value: 'f g' },
    ]);
    expect(eventsOf('entry', ':x: a \\\n\n== One')).toMatchObject([{ value: 'a', end: { line: 1 } }]);
  });

  it('keep a value with its references replaced and its brackets as entities', () => {
    expect(valueAfter(':a: 1\n:x: {a}<2>&{nope}')).toBe('1&lt;2&gt;&amp;{nope}');
    expect(valueAfter(String.raw`:a: 1
:x: \{a}{sp}{A}`)).toBe('{a} 1');
  });

  it('keep a value as `pass:[]` says', () => {
    expect(valueAfter(':a: 1\n:x: pass:[<{a}>]')).toBe('<{a}>');
    expect(valueAfter(':a: 1\n:x: pass:a[<{a}>]')).toBe('<1>');
    expect(valueAfter(':a: 1\n:x: pass:c,a[<{a}>]')).toBe('&lt;1&gt;');
  });

  it('change nothing the render has locked', () => {
    const structure = read(':x: 2\n:x!:', { attributes: { x: '1' }, locked: ['x'] });
    expect(structure.attributes.get('x')).toBe('1');
    expect(structure.events).toHaveLength(2);
    expect(valueAfter(':x: 2', 'x', { x: '1' })).toBe('2');
  });

  it('change the flags of the doctype in the header alone', () => {
    const { attributes } = read(':doctype: book\n\ntext', { attributes: { backend: 'html5', basebackend: 'html' } });
    expect([...attributes.keys()].filter((name) => name.includes('doctype'))).toEqual(['doctype', 'doctype-book', 'backend-html5-doctype-book', 'basebackend-html-doctype-book']);
    expect(read('text\n\n:doctype: book\n\ntext').attributes.has('doctype-book')).toBe(false);
  });

  it('turn `showtitle` and `notitle` against each other', () => {
    expect(valueAfter(':showtitle!:', 'notitle')).toBe('');
    expect(valueAfter(':notitle:\n:showtitle:', 'notitle')).toBeUndefined();
  });

  it('turn `showtitle` and `notitle` against each other in the body too', () => {
    expect(shownBelow(':showtitle:').has('notitle')).toBe(false);
    expect(shownBelow(':showtitle:').has('showtitle')).toBe(true);
    expect(shownBelow(':showtitle!:').has('notitle')).toBe(true);
    expect(shownBelow(':notitle!:').has('showtitle')).toBe(false);
  });
});

describe('attributes as the text sees them', () => {
  it('have no `title` from the header, which the render forgets when it comes to the text', () => {
    expect(read('= D\n:title: T\n\nx').shownAttributes.has('title')).toBe(false);
    expect(read('= D\n:title: T\n\nx').attributes.get('title')).toBe('T');
    expect(read('= D\n:title: T\n\n:title: U\n\nx').shownAttributes.get('title')).toBe('U');
    expect(shownTextsOf('= D\n:title: T\n:attribute-missing: drop-line\n\n* {title}')).toEqual(['D', '{title}']);
  });

  it('are not set in a passthrough on a line that is dropped', () => {
    expect(read('w pass:a[{counter:x}] {set:z!}\npass:a[{set:y:1}]').shownAttributes.get('x')).toBeUndefined();
    expect(read('w pass:a[{counter:x}] {set:z!}\npass:a[{set:y:1}]').shownAttributes.get('y')).toBe('1');
  });

  it('hold what is set below the last block', () => {
    expect(read(':a: 1\n\ntext\n\n:k: v').shownAttributes.get('k')).toBe('v');
    expect(read('= T\n\n:k: v\n\n:a!:\n').shownAttributes.get('k')).toBe('v');
    expect(read(':a: 1\n\ntext\n\n:a!:').shownAttributes.has('a')).toBe(false);
  });

  it('count from the block below their entry on', () => {
    expect(read('text\n\n:x: 1\n\n{counter:x}').shownAttributes.get('x')).toBe('2');
    expect(read('text\n\n:x: 1\n\n{counter:x}').attributes.get('x')).toBe('1');
    expect(read('text\n\n:x: 1\n\ntext').shownAttributes.get('x')).toBe('1');
    expect(read('text\n\n:x: 1\n\n////\nc\n////\n\ntext').shownAttributes.has('x')).toBe(true);
  });

  it('are set by `{set:}` and counters in the text of a block, for the text alone', () => {
    const structure = read('{set:x:1}{counter:n}{counter2:n}\n\n{set:y:1}{set:y!}');
    expect([structure.shownAttributes.get('x'), structure.shownAttributes.get('n'), structure.shownAttributes.has('y')]).toEqual(['1', '2', false]);
    expect(structure.attributes.has('x')).toBe(false);
  });

  it('are not set by a section title for conditions where the render needs no id of it', () => {
    for (const [start, count] of [['', 2], [':sectids!:\n\n', 1], [':sectids!:\n\n[#a]\n', 2], [':sectids!:\n\n[discrete]\n', 2]] as const) {
      expect([start, titlesOf(`${start}== H {set:k:v}\n\nifdef::k[]\n== I\nendif::[]`).length]).toEqual([start, count]);
    }
  });

  it('are set by `{set:}` in a title for conditions too', () => {
    expect(titlesOf('== One {set:x:1}\n\nifdef::x[== Two]')).toEqual(['section 1 One {set:x:1}', 'section 1 Two']);
    expect(read('.One {set:x:1}\ntext').attributes.get('x')).toBe('1');
  });

  it.each([
    ['', '1'], ['4', '5'], ['a', 'b'], ['az', 'ba'], ['zz', 'aaa'], ['Z', 'AA'], ['a9', 'b0'], ['1.9', '2.0'], ['09', '10'], ['zZ9', '1aA0'], ['-', '.'],
  ])('count on from %j to %s', (from, to) => {
    expect(read(`:n: ${from}\n\n{counter:n}`).shownAttributes.get('n')).toBe(to);
  });

  it('count from the number given with a counter', () => {
    expect(read('{counter:n:5} {counter:n}').shownAttributes.get('n')).toBe('6');
    expect(read('{counter:n}{counter:n}', { attributes: { n: '3' }, locked: ['n'] }).shownAttributes.get('n')).toBe('3');
  });

  it('decide what becomes of a macro with an unknown reference', () => {
    expect(shownTextsOf(':attribute-missing: drop\n\n.T\nimage::{x}[]')).toEqual(['T']);
    expect(shownTextsOf(':attribute-missing: drop-line\n\n.T\nimage::{x}[]')).toEqual([]);
    expect(shownTextsOf('.T\nimage::{set:x!}[]')).toEqual([]);
    expect(shownTextsOf(':attribute-undefined: drop\n\n.T\nimage::{set:x!}[]')).toEqual(['T']);
  });

  it('drop a line with an unknown reference where the document says so', () => {
    const start = ':attribute-missing: drop-line\n\n';
    for (const [text, shown] of [
      ['a {x}\nb', ['b']], ['* a {x}\nb', ['b']], ['|===\n|a {x}\nb\n|===', ['b']], ['.a {x}\nb', ['b']], ['a {x}:: b', ['b']], ['== a {x}\n\nb', ['b']],
      ['+a {x}+ b', ['+a {x}+ b']], ['a pass:[{x}]', ['a pass:[{x}]']], ['{set:x:1}{x}', ['{set:x:1}{x}']], ['* {set:x:1}{x}', ['{set:x:1}{x}']], ['* {counter:x} {x}', ['{counter:x} {x}']], [String.raw`\{x}`, [String.raw`\{x}`]],
    ] as const) expect(shownTextsOf(start + text)).toEqual(shown);
    expect(shownTextsOf('a {x}')).toEqual(['a {x}']);
    expect(shownTextsOf('* a {set:x!}\nb')).toEqual(['b']);
  });

  it('keep a line of an item, title or cell whose reference another text sets or unsets, as the render replaces those texts first', () => {
    const start = ':attribute-missing: drop-line\n:k: v\n\n';
    for (const [text, shown] of [
      ['{set:k!}\n\n* {k} a', ['{k} a']], ['{set:k!}\n\n.{k} a\nb', ['{k} a', 'b']], ['{set:k!}\n\n|===\n|{k} a\n|===', ['{k} a']], ['{set:k!}\n\n{k} a:: b', ['{k} a', 'b']], ['{set:k!}\n\n{k} a', []],
      ['* {set:x:1} a\n{x} b', ['{set:x:1} a', '{x} b']], ['* {counter:x} a\n* {x} b', ['{counter:x} a', '{x} b']], ['{set:x!}\n\n* {x} a\nb', ['b']], ['{set:k!}\n\n:k!:\n\n* {k} a\nb', ['b']], ['[partintro]\n{set:x:1}a\n\n* {x} b\nc', ['c']],
    ] as const) expect([text, shownTextsOf(start + text)]).toEqual([text, shown]);
  });

  it('are not touched behind a backslash or without an end', () => {
    expect(read(String.raw`\{set:x:1} {set:y:1\} {set:z:1`).shownAttributes.has('x')).toBe(false);
    expect(read(String.raw`{set:y:1\} {set:z:1`).shownAttributes.has('y')).toBe(false);
    expect(read('{set:z:1').shownAttributes.has('z')).toBe(false);
  });

  it('drop such a line although it has a plus that keeps nothing as it is', () => {
    const start = ':attribute-missing: drop-line\n\n';
    for (const [text, shown] of [
      ['C++ a {x}\nb', ['b']], ['a {x} +\nb', ['b']], ['+a+ {x} +b+\nc', ['c']], ['a+b {x} c+d\ne', ['e']], ['pass:a[{x}] a\nb', ['pass:a[{x}] a', 'b']], ['pass:[a] {x}\nb', ['b']], [String.raw`pass:[a\] {x}] b`, [String.raw`pass:[a\] {x}] b`]],
      ['++a {x}++', ['++a {x}++']], ['+++a {x}+++', ['+++a {x}+++']], ['+++a {x}++ {y} b+++', ['+++a {x}++ {y} b+++']], ['+++a {x}++ b', ['+++a {x}++ b']], ['$$a\n{x}$$', ['$$a', '{x}$$']], ['$$a {x}\nb', ['b']], ['stem:[{x}]', ['stem:[{x}]']],
      ['{set:x:1}a\n{x} b', ['{set:x:1}a', '{x} b']], ['a {set:x:1}{set:x!}{x}\nb', ['b']],
    ] as const) expect([text, shownTextsOf(start + text)]).toEqual([text, shown]);
  });

  it('are not set or counted in what is kept as it is', () => {
    const shown = read('+{set:x:1}+ pass:q[{counter:y}] {set:z:1}').shownAttributes;
    expect(['x', 'y', 'z'].map((name) => shown.get(name))).toEqual([undefined, undefined, '1']);
  });

  it.each(['Great 👍+1 from {counter:n}', '💻++ {counter:n}', '👍`+x {counter:n}', '👍[a]+ {counter:n}', '👍++++++👍 {counter:n}'])('are counted behind a character of two units and a mark that opens nothing: %s', (text) => {
    expect(read(text).shownAttributes.get('n')).toBe('1');
    expect(read(`A\n=\n\n${text}`).shownAttributes.get('n')).toBe('1');
  });

  it('drop all lines a passthrough joins when one of them is dropped', () => {
    const dropping = { attributes: { 'attribute-missing': 'drop-line' } };
    expect(shownTextsOf('a\nC++ {nope} b\nC++ {nope} c\nd', dropping)).toEqual(['a', 'd']);
    expect(shownTextsOf('a {nope}\nC++ b\nC++ c\nd', dropping)).toEqual(['C++ b', 'C++ c', 'd']);
    expect(shownTextsOf('a {nope} ++b\nc++ d\ne', dropping)).toEqual(['e']);
    expect(read('a {nope} ++b\nc++ {counter:n}\ne', dropping).shownAttributes.get('n')).toBe('1');
  });

  it('know other passthroughs below an underlined title of the document', () => {
    const start = 'One\n===\n:attribute-missing: drop-line\n\n';
    for (const [text, shown] of [['`a {x}`', ['`a {x}`']], ['+a {x}+\nb', ['b']], ['++a {x}++\nb', ['b']], ['+++a {x}+++', ['+++a {x}+++']]] as const) expect([text, shownTextsOf(start + text)]).toEqual([text, ['One', ...shown]]);
    expect(shownTextsOf(':attribute-missing: drop-line\n\n`a {x}`\nb')).toEqual(['b']);
  });

  it('are set and counted last in a passthrough whose references are replaced', () => {
    const shown = read('pass:a[{set:x:1}] pass:[{counter:y}] stem:a[{set:z:1}] {set:x:2}\n{set:y:4}').shownAttributes;
    expect(['x', 'y', 'z'].map((name) => shown.get(name))).toEqual(['1', '5', '1']);
    expect(read('[subs=-attributes]\npass:a[{set:x:1}] {set:y:1}').shownAttributes.has('x')).toBe(true);
    expect(read('[subs=-attributes]\npass:a[{set:x:1}] {set:y:1}').shownAttributes.has('y')).toBe(false);
    expect(read('[subs=attributes]\n+{set:x:1}+').shownAttributes.has('x')).toBe(true);
  });

  it.each(["'''", '<<<', '++++\na\n++++', '[discrete]\n== a', 'toc::[]'])('keep the text of a title that the render drops above %j', (block) => {
    const texts = read(`.T <<x>>\n${block}`).markup.filter(({ lines }) => lines[0]?.text === 'T <<x>>');
    expect(texts.map(({ isShown }) => isShown)).toEqual([false]);
  });

  it('show the title of a table of contents where it stands in the text', () => {
    expect(shownTextsOf('= D\n:toc: macro\n\n.T\ntoc::[]')).toEqual(['D', 'T']);
    expect(shownTextsOf('= D\n:toc:\n\n.T\ntoc::[]')).toEqual(['D']);
  });

  it.each(['* a', 'a::\nb', '<1> a', '|===\n|a\n|===', '====\na\n====', "'''", '++++\na\n++++', '[pass]\na', 'toc::[]', 'a', '> a', '[quote]\na'])('are set by a title above %j', (block) => {
    expect(titlesOf(`.T {counter:x}\n${block}\n\nb\n\nifdef::x[]\n== Yes\nendif::[]`)).toEqual(['section 1 Yes']);
  });

  it('are set by a title only once the block below it is read, and never by that of an image', () => {
    // The line below a list decides where it ends, and is asked for a directive before.
    expect(titlesOf('.T {counter:x}\n* a\n\nifdef::x[]\n== Yes\nendif::[]')).toEqual([]);
    expect(titlesOf('.T {counter:x}\nimage::a.png[]\n\nb\n\nifdef::x[]\n== Yes\nendif::[]')).toEqual([]);
  });

  it('end behind a wrapped line that holds nothing but the mark', () => {
    expect(eventsOf('entry', ':a: b \\\n \\\n:c: d')).toMatchObject([{ name: 'a', value: String.raw`b \ `.trimEnd() }, { name: 'c', value: 'd' }]);
    expect(eventsOf('entry', ':a: b +\n +\n:c: d')).toMatchObject([{ name: 'a', value: 'b +' }, { name: 'c', value: 'd' }]);
    expect(eventsOf('entry', ':a: b \\\n  c \\\n d')).toMatchObject([{ name: 'a', value: 'b c d' }]);
  });

  it('keep the title of a document shown or hidden as the render has it', () => {
    const text = ':notitle:\n:showtitle!:\n\nifdef::notitle[]\n== Hidden\nendif::[]';
    expect(titlesOf(text, { attributes: { showtitle: '' }, locked: ['showtitle'] })).toEqual([]);
    expect(titlesOf(text, { attributes: { showtitle: '' } })).toEqual(['section 1 Hidden']);
    expect(titlesOf(text)).toEqual(['section 1 Hidden']);
    expect(titlesOf(':showtitle:\n\nifdef::showtitle[]\n== Shown\nendif::[]', { attributes: { notitle: '', showtitle: '' }, locked: ['notitle'] })).toEqual([]);
    expect(titlesOf('ifdef::notitle[]\n== Hidden\nendif::[]', { locked: ['showtitle'] })).toEqual(['section 1 Hidden']);
    expect(titlesOf(':showtitle:\n\nifdef::showtitle[]\n== Shown\nendif::[]', { attributes: { notitle: '', showtitle: '' }, locked: ['showtitle'] })).toEqual(['section 1 Shown']);
  });

  it('are without those a file around this one has unset, until it sets them itself', () => {
    const text = 'ifdef::figure-caption[]\n== Yes\nendif::[]';
    expect(titlesOf(text)).toEqual(['section 1 Yes']);
    expect(titlesOf(text, { unset: ['figure-caption'] })).toEqual([]);
    expect(titlesOf(`:figure-caption: Fig.\n\n${text}`, { unset: ['figure-caption'] })).toEqual(['section 1 Yes']);
    expect(titlesOf(text, { attributes: { 'figure-caption': 'Fig.' }, unset: ['figure-caption'] })).toEqual(['section 1 Yes']);
  });

  it('drop the line that unsets one as long as nothing else is asked for', () => {
    expect(shownTextsOf(':attribute-undefined:\n\na {set:x!}\nb')).toEqual(['b']);
    expect(shownTextsOf(':attribute-undefined: drop\n\na {set:x!}\nb')).toEqual(['a {set:x!}', 'b']);
  });

  it('leave a value the render has locked as it is, below which the numbers of sections can be turned off', () => {
    const { attributes, shownAttributes } = read('= T\n:sectnums:\n\na\n\n:sectnums!:\n:y: 2\n\nb', { attributes: { y: '1' }, locked: ['y'] });
    expect([attributes.has('sectnums'), attributes.get('y'), shownAttributes.get('y')]).toEqual([false, '1', '1']);
  });
});

describe('attributes nobody writes', () => {
  it('leave the numbers of sections to the body, although the render has set them', () => {
    const given = { attributes: { sectnums: '' }, locked: ['sectnums'] };
    expect(asked('x\n\n:sectnums!:\n\nifdef::sectnums[]', given)).toEqual([]);
    expect(asked(':sectnums!:\n\nifdef::sectnums[]', given)).toEqual(['section 1 Yes']);
    expect(asked('x\n\n:numbered!:\n\nifdef::sectnums[]', { attributes: { numbered: '' }, locked: ['numbered'] })).toEqual([]);
    expect(asked('x\n\n:sectnums:\n\nifdef::sectnums[]', { locked: ['sectnums'] })).toEqual([]);
  });

  it('say that a render without a page around it shows no title', () => {
    const hidden = 'ifdef::notitle[]';
    expect(asked(hidden, { attributes: { embedded: '' } })).toEqual(['section 1 Yes']);
    expect(asked(hidden)).toEqual([]);
    expect(asked(hidden, { attributes: { embedded: '', showtitle: '' } })).toEqual([]);
    expect(asked(hidden, { attributes: { embedded: '' }, locked: ['notitle'] })).toEqual([]);
  });

  it('make a man page of what is rendered to one', () => {
    expect(asked('ifdef::doctype-manpage[]', { attributes: { backend: 'manpage' } })).toEqual(['section 1 Yes']);
    expect(asked('ifdef::doctype-manpage[]', { attributes: { backend: 'manpage', doctype: 'book' }, locked: ['doctype'] })).toEqual(['section 1 Yes']);
  });

  it.each(['asciidoctor-version', 'docdate', 'doctime', 'docdatetime', 'docyear', 'localdate', 'localtime', 'localdatetime', 'localyear', 'stylesdir', 'iconsdir', 'user-home', 'docdir', 'max-include-depth'])('are there from the start: %s', (name) => {
    expect(asked(`ifdef::${name}[]`)).toEqual(['section 1 Yes']);
  });

  it('follow from what the render gives', () => {
    const html = { attributes: { backend: 'html5', basebackend: 'html', filetype: 'html', imagesdir: 'pics' } };
    const { attributes } = read('', html);
    expect(['outfilesuffix', 'htmlsyntax', 'iconsdir', 'stylesdir'].map((name) => attributes.get(name))).toEqual(['.html', 'html', 'pics/icons', '.']);
    expect(read('', { attributes: { basebackend: 'pdf', filetype: 'pdf' } }).attributes.get('outfilesuffix')).toBe('.pdf');
    expect(read('', { attributes: { basebackend: 'pdf', filetype: 'pdf' } }).attributes.has('htmlsyntax')).toBe(false);
    expect(read('', { attributes: { docyear: '1999' } }).attributes.get('docyear')).toBe('1999');
  });

  it('have the flags of the doctype the render gives', () => {
    const book = { attributes: { doctype: 'book', backend: 'html5', basebackend: 'html' }, locked: ['doctype'] };
    for (const name of ['doctype-book', 'backend-html5-doctype-book', 'basebackend-html-doctype-book']) expect(read('', book).attributes.has(name)).toBe(true);
    expect(read('', book).attributes.has('doctype-article')).toBe(false);
  });

  it('cannot be taken away by an entry when they say what renders the document', () => {
    expect(asked(':asciidoctor!:\n:docdir!:\n:user-home!:\n\nifdef::asciidoctor+docdir+user-home[]')).toEqual(['section 1 Yes']);
    expect(asked(':docyear!:\n\nifdef::docyear[]')).toEqual([]);
  });

  it('keep an older name the render gives next to the current one where the render locks it', () => {
    const given = { attributes: { numbered: '', hardbreaks: '' } };
    expect(asked('ifdef::numbered+hardbreaks[]', { ...given, locked: ['numbered', 'hardbreaks'] })).toEqual(['section 1 Yes']);
    expect(asked('ifdef::numbered,hardbreaks[]', given)).toEqual([]);
    expect(asked('ifdef::sectnums+hardbreaks-option[]', given)).toEqual(['section 1 Yes']);
    expect(asked(':numbered:\n\nifdef::numbered[]')).toEqual([]);
    expect(read('', { attributes: { numbered: '' } }).attributes.has('sectnums')).toBe(true);
    expect(read(':sectnums!:', { attributes: { numbered: '' }, locked: ['numbered'] }).attributes.has('sectnums')).toBe(true);
  });

  it.each([
    [':toc: left', { 'toc': '', 'toc-position': 'left', 'toc-placement': 'auto', 'toc-class': 'toc2' }],
    [':toc2:', { 'toc': '', 'toc2': undefined, 'toc-position': 'left', 'toc-placement': 'auto', 'toc-class': 'toc2' }],
    [':toc: >', { 'toc': '', 'toc-position': 'right', 'toc-class': 'toc2' }],
    [':toc: macro', { 'toc': '', 'toc-position': 'content', 'toc-placement': 'macro', 'toc-class': undefined }],
    [':toc:\n:toc-placement: preamble', { 'toc': '', 'toc-position': 'content', 'toc-placement': 'preamble', 'toc-class': undefined }],
    [':toc:\n:toc-placement!:', { 'toc': '', 'toc-position': 'content', 'toc-placement': 'macro' }],
    [':toc:\n:toc-position: right\n:toc-class: mine', { 'toc': '', 'toc-position': 'right', 'toc-class': 'mine' }],
    [':toc: foo', { 'toc': '', 'toc-position': undefined, 'toc-placement': 'auto', 'toc-class': undefined }],
    [':toc:', { 'toc': '', 'toc-position': undefined, 'toc-placement': 'auto', 'toc-class': undefined }],
    [':icons: svg', { icons: '', icontype: 'svg' }],
    [':icons: image', { icons: '', icontype: undefined }],
    [':icons: font', { icons: 'font', icontype: undefined }],
    [':icons: svg\n:icontype: gif', { icons: 'svg', icontype: 'gif' }],
    [':compat-mode:\n:language: ruby', { 'source-language': 'ruby' }],
    [':language: ruby', { 'source-language': undefined }],
    [':title: T', { doctitle: 'T' }],
  ])('stand below a header as the render keeps them: %j', (header, expected) => {
    const { attributes, shownAttributes } = read(`${header}\n\nfoo`);
    for (const [name, value] of Object.entries(expected)) expect([name, attributes.get(name), shownAttributes.get(name)]).toEqual([name, value, value]);
  });

  it('stay as they are written in an entry below the header', () => {
    expect(read('foo\n\n:toc: left').attributes.get('toc')).toBe('left');
  });

  it('take the roles in the style of a list above the title', () => {
    expect(read('[.a.b]\n= Doc').attributes.get('role')).toBe('a b');
    expect(read('[role=x]\n[.a]\n= Doc').attributes.get('role')).toBe('x a');
    expect(read('[.a,role=x]\n= Doc').attributes.get('role')).toBe('x a');
  });

  it('take the text for references from an anchor above the title', () => {
    expect(read('[[a, My text]]\n= Doc').attributes.get('reftext')).toBe('My text');
    expect(titlesOf('[[a,{set:x:1}T]]\nfoo\n\nifdef::x[]\n== Yes\nendif::[]')).toEqual(['section 1 Yes']);
  });

  it('make an article of a document whose doctype is given without a value', () => {
    expect(titlesOf('= T\n\n[preface]\n== A', { attributes: { doctype: '' } })).toEqual(titlesOf('= T\n\n[preface]\n== A'));
    expect(read('a', { attributes: { doctype: '' } }).attributes.has('doctype-article')).toBe(true);
  });
});

describe('sets and counters in passthroughs with marks of another kind', () => {
  it.each([
    [String.raw`\$$ {set:x:1} $$`, ['x']], [String.raw`\\$$ {set:x:1} $$`, ['x']], [String.raw`\\\$$ {set:x:1} $$`, ['x']],
    [String.raw`\pass:[{set:x:1}]`, ['x']], [String.raw`\pass:q[{set:x:1}]`, ['x']], [String.raw`\stem:[{set:x:1}]`, ['x']], [String.raw`\latexmath:[{set:x:1}]`, ['x']],
    [String.raw`\+{set:x:1}+`, ['x']], [String.raw`[a]\+{set:x:1}+`, ['x']], [String.raw`\[a]+{set:x:1}+`, ['x']], [String.raw`\[a]++{set:x:1}++`, []], [String.raw`[a]\$$ {set:x:1}$$`, ['x']],
    [String.raw`\+++{set:x:1}+++`, ['x']], [String.raw`\+++a{set:x:1}+++`, []], [String.raw`\\++{set:x:1}++`, ['x']],
    ['[x-]+{set:x:1}+', ['x']], ['[a x-]+{set:x:1}+', ['x']], ['[x-]++{set:x:1}++', ['x']], ['[a x-]++{set:x:1}++', ['x']], ['[a]+{set:x:1}+', []], ['[a]++{set:x:1}++', []], ['[x-]$${set:x:1}$$', []], ['[x-]`{set:x:1}`', []], ['[a]`{set:x:1}`', ['x']],
    ['[a++b]++{set:x:1}++', []], ['+a++{set:x:1}+', ['x']], ['+a {set:x:1}+', []], ['+a+ ++{set:x:1}++ +{set:y:1}+', []], ['a+{set:x:1}+', ['x']], ['+{set:x:1}+a', ['x']], ['+ {set:x:1}+', ['x']], ['stem:[]{set:x:1}]', []], ['stem:a[+{set:x:1}+ {set:y:1}]', ['y']],
    ['+a++++{set:x:1}+++b {set:y:1}+', []], ['++++{set:x:1}++++', []], ['+++{set:x:1}++', []], ['$$++{set:x:1}$$++', []],
  ])('are found as Asciidoctor finds them: %j', (text, expected) => {
    expect(namesIn(`${text}\n\nfoo`)).toEqual(expected);
  });

  it.each([
    ['`{set:x:1}`', []], [`${BACKSLASH}\`{set:x:1}\``, ['x']], [`[a]${BACKSLASH}\`{set:x:1}\``, ['x']], [`${BACKSLASH}[a]\`{set:x:1}\``, []], ['[a]`{set:x:1}`', []], ['a`{set:x:1}`', ['x']], ['+{set:x:1}+', ['x']], ['++{set:x:1}++', ['x']], ['+++{set:x:1}+++', []], ['` {set:x:1}`', ['x']],
  ])('are found in the compatibility mode: %j', (text, expected) => {
    expect(namesIn(`${text}\n\nfoo`, true)).toEqual(expected);
  });

  it('do not reach over the end of the passthrough they stand in', () => {
    expect(namesIn('pass:[{set:x:v] {set:y:v}\n\nfoo')).toEqual(['y']);
    expect(namesIn('{set:x:+v}+ w} +{set:y:v}+\n\nfoo')).toEqual(['x']);
  });

  it.each([
    ['pass:a[{set:x] pass:a[{set:y:1}]', ['y']], ['pass:n[+{set:x:1}+ {set:y:2}]', ['y']], ['pass:quotes[{set:x:1}] pass:attributes[{set:y:1}]', ['y']], ['pass:foo,a[{set:x:1}]', ['x']],
    ['+++a {set:x:1} b', ['x']], ['$$a ++b $$c +++d {set:x:1}+++ ++e', []], ['pass:[a {set:x:1} b', ['x']], [String.raw`pass:a[a \] {set:x:1}`, ['x']], ['stem:[a stem:[{set:x:1} b', ['x']], ['stem:[a {set:x:1}] b', []],
    ['[x-]++a [x-]+{set:x:1}+ b++', ['x']], ['[x-]++a +{set:x:1}+ b++', []],
  ])('set %j as %j', (text, names) => {
    expect(namesIn(text)).toEqual(names);
  });

  it('set nothing between other marks in a passthrough of the compatibility mode', () => {
    expect(namesIn('++a `{set:x:1}` b++ {set:y:2}', true)).toEqual(['y']);
    expect(namesIn('++a $$ {set:x:1} $$ b++ {set:y:2}', true)).toEqual(['y']);
  });
});

describe('attributes as the render writes them', () => {
  it('drop one line of a wrapped value, and not all of it', () => {
    expect(read(':attribute-missing: drop-line\n:k: a + \\\n b {nope}').attributes.get('k')).toBe('a +');
    expect(read(':attribute-missing: drop-line\n:k: a {nope}').attributes.get('k')).toBe('');
  });

  it('hold entities where Asciidoctor has them for a character', () => {
    expect(read(':k: {plus}{cpp}{sp}{lt}').attributes.get('k')).toBe('&#43;C&#43;&#43; <');
    expect(asked('ifeval::["{plus}" == "+"]')).toEqual([]);
    expect(asked(':plus: +\n\nifeval::["{plus}" == "+"]')).toEqual(['section 1 Yes']);
  });

  it('are gone when the render has unset them', () => {
    const unset = { locked: ['sectids', 'table-caption', 'stylesdir', 'doctype'] };
    expect(asked('ifdef::sectids,table-caption[]', unset)).toEqual([]);
    expect(asked('ifdef::stylesdir+doctype-article[]', unset)).toEqual(['section 1 Yes']);
  });

  it.each([
    'a [[b,T {set:x:1}]] c', '[[b,T {set:x:1}]]', '[[b, {set:x:1} ]]', 'a anchor:b[T {set:x:1}] c', String.raw`anchor:b[T\] {set:x:1}]`, 'a\n[[b,{nope}]] [[c,{set:x:1}]]', '* [[b,{set:x:1}]] c', '. [[b,{set:x:1}]] c', '<1> [[b,{set:x:1}]] c', '[[b,{set:x:1}]] c:: d',
    '[[b]] {set:x:1}:: d', '|===\n|[[b,{set:x:1}]] c\n|===', '|===\na|a [[b,{set:x:1}]]\n\nifdef::x[c]\n|===\n\n:x: 1', 'NOTE: a [[b,{set:x:1}]]', '> a [[b,{set:x:1}]]', '"a [[b,{set:x:1}]]"\n-- c',
  ])('are set by the label of an anchor in %j', (block) => {
    expect(titlesOf(`${block}\n\nifdef::x[]\n== Yes\nendif::[]`)).toEqual(['section 1 Yes']);
  });

  it.each([
    'a {set:x:1} [[b]]', String.raw`a \[[b,{set:x:1}]] c`, 'a [[[b,{set:x:1}]]] c', 'x [[a,{y}]][[b,{set:x:1}]]', '* a\n[[b,{set:x:1}]] c', '[[b,{set:x:1}', '[[1,{set:x:1}]]', 'anchor:b[{set:x:1}', '* a [[b,{set:x:1}]]', '* [[b]] {set:x:1}', '|===\n|a [[b,{set:x:1}]] c\n|===',
    'anchor:a[] b {set:x:1} c]', '* [[a,{set:x:1} b', '[[a b {set:x:1}]] c', '[[a,plain]] {set:x:1}',
    ',===\n[[b,{set:x:1}]] c\n,===', '  [[b,{set:x:1}]]', '----\n[[b,{set:x:1}]] c\n----', '[[b ]] [[c]] {set:x:1}', '== A [[b,{set:x:1}]]',
  ])('are not set by %j', (block) => {
    expect(titlesOf(`${block}\n\nifdef::x[]\n== Yes\nendif::[]`)).not.toContain('section 1 Yes');
  });

  it('drop the line that unsets one, be it locked or not', () => {
    const locked = { attributes: { k: '1' }, locked: ['k'] };
    expect(shownTextsOf('see {set:k!} x\ny', locked)).toEqual(['y']);
    expect(shownTextsOf('see {set:k:2} x\ny', locked)).toEqual(['see {set:k:2} x', 'y']);
    expect(read(':a: b{set:k!}c', locked).attributes.get('a')).toBe('');
  });

  it('give the document a title that belongs to the abstract of a book', () => {
    const abstract = ':doctype: book\n\n[abstract]\nx';
    expect(shownTextsOf(abstract)).toEqual([]);
    expect(shownTextsOf(abstract, { attributes: { doctitle: 'Y' }, locked: ['doctitle'] })).toEqual(['x']);
    expect(shownTextsOf(`:doctitle: Y\n${abstract}`)).toEqual(['x']);
  });

  it('drop the title of the document as they drop any line', () => {
    expect(read('= Doc {nope}', { attributes: { 'attribute-missing': 'drop-line' } }).attributes.get('doctitle')).toBe('');
    expect(read('= Doc {nope}').attributes.get('doctitle')).toBe('Doc {nope}');
  });
});

describe('an entry for the backend', () => {
  const html = { backend: 'html5', basebackend: 'html', filetype: 'html' };
  const about = (text: string, locked: string[] = []): string[] => {
    const { attributes } = read(text, { attributes: html, locked });
    return [...attributes].filter(([name]) => /backend|filetype|htmlsyntax|outfilesuffix|pagewidth/.test(name)).map(([name, value]) => (value === '' ? name : `${name}=${value}`)).toSorted();
  };
  const htmlNames = ['backend-html5', 'backend-html5-doctype-article', 'backend=html5', 'basebackend-html', 'basebackend-html-doctype-article', 'basebackend=html', 'filetype-html', 'filetype=html', 'htmlsyntax=html', 'outfilesuffix=.html'];

  it('has flags for what the render gives', () => {
    expect(about('')).toEqual(htmlNames);
  });

  it('knows the short and the older names', () => {
    expect(about(':backend: html')).toEqual(htmlNames);
    expect(about(':backend: xhtml')).toEqual(htmlNames.map((name) => name.replace('syntax=html', 'syntax=xml')));
    expect(about(':htmlsyntax: xml\n:backend: html5')).toEqual(about(':backend: xhtml'));
    expect(about(':htmlsyntax!:\n:backend: html5')).toEqual(htmlNames);
  });

  it('changes all that depends on it', () => {
    expect(about(':backend: docbook\n:doctype: book')).toEqual([
      'backend-docbook5', 'backend-docbook5-doctype-book', 'backend=docbook5', 'basebackend-docbook', 'basebackend-docbook-doctype-book', 'basebackend=docbook', 'filetype-xml', 'filetype=xml', 'htmlsyntax=html', 'outfilesuffix=.xml', 'pagewidth=425',
    ]);
    expect(about(':doctype: book\n:backend: docbook5')).toEqual(about(':backend: docbook\n:doctype: book'));
    expect(about(':backend: docbook5\n:backend: html5')).toEqual(htmlNames);
    expect(about(':backend: own:html5')).toContain('backend-own');
    expect(about(':backend: 5')).toContain('basebackend-');
  });

  it('changes no more than the value when it stands below the header or asks for nothing', () => {
    const names = about('');
    expect(about('a\n\n:backend: docbook5\n\nb')).toEqual(names.map((name) => (name === 'backend=html5' ? 'backend=docbook5' : name)));
    expect(about(':backend: docbook5', ['backend'])).toEqual(names);
    expect(about(':backend: docbook5', ['backend', 'outfilesuffix'])).toEqual(names);
    expect(about(':backend: docbook5', ['outfilesuffix'])).toContain('outfilesuffix=.html');
  });

  it('names the backend of a document that is rendered to none, and changes nothing without a value', () => {
    expect(asked('= T\n:backend: docbook5\n\nifdef::backend-docbook5[]')).toEqual(['document 0 T', 'section 1 Yes']);
    expect(asked('= T\n:backend:\n\nifdef::backend-html5[]', { attributes: { backend: 'html5', 'backend-html5': '' } })).toEqual(['document 0 T', 'section 1 Yes']);
  });
});
