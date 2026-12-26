import { readStructure } from '../../src/reader';
import { eventsOf, kindsOf, read, shownTextsOf, titlesOf } from './reading';

/** A title right below an include whose target is empty. */
const belowEmptyTarget = (policy: string): string => `:attribute-missing: ${policy}\n:e:\n\ninclude::{e}[]\n== One`;

/** A host that calls its files by ids. */
const answerWithId = () => ({ file: '1234', content: 'ifdef::x[]\na  \nendif::[]' });

describe('include directives', () => {
  it('put the lines of a file in their place', () => {
    const structure = read('include::a.adoc[]\n== Not one\n\n== Below', { files: { 'a.adoc': '== Above\n\ntext\n' } });
    expect(structure.events.filter((event) => event.type === 'heading').map(({ title, place }) => [title, place.file, place.line])).toEqual([['Above', 'a.adoc', 1], ['Below', 'main.adoc', 4]]);
    expect(structure.lines.get('a.adoc')).toEqual(['title', 'blank', 'text', 'blank']);
    expect(structure.lines.get('main.adoc')).toEqual(['include', 'text', 'blank', 'title']);
  });

  it('say what became of them', () => {
    const files = { 'a.adoc': 'x' };
    expect(eventsOf('include', ':name: a\n\ninclude::{name}.adoc[]\ninclude::b.adoc[]', { files }).map(({ target, outcome }) => [target, outcome])).toEqual([['a.adoc', 'read'], ['b.adoc', 'missing']]);
    expect(eventsOf('include', 'include::a.adoc[]')).toMatchObject([{ outcome: 'unavailable' }]);
    expect(kindsOf('a\ninclude::b.adoc[]\nb', { files })).toEqual(['text', 'include', 'text']);
  });

  it('stay in the text where the render includes nothing', () => {
    const structure = readStructure('a\n\ninclude::b.adoc[]', { file: 'x', resolveInclude: () => 'text' });
    expect(structure.events).toMatchObject([{ type: 'include', outcome: 'text' }]);
    expect(structure.markup.map((text) => text.lines[0]?.text)).toEqual(['a', 'link:b.adoc[role=include]']);
  });

  it('that are missing are a paragraph, unless they are optional', () => {
    const files = {};
    expect(titlesOf('include::a.adoc[]\n== One', { files })).toEqual([]);
    expect(titlesOf('include::a.adoc[opts=optional]\n== One', { files })).toEqual(['section 1 One']);
    expect(titlesOf(':attribute-missing: drop-line\n\ninclude::{x}.adoc[]\n== One', { files })).toEqual(['section 1 One']);
  });

  it('are not looked for when an attribute in their target is missing and the document warns of it', () => {
    const files = { '.adoc': '== In', 'a.adoc': '== A' };
    const warn = ':attribute-missing: warn\n:a: a\n\n';
    expect(eventsOf('include', `${warn}include::{x}.adoc[]`, { files })).toMatchObject([{ outcome: 'missing' }]);
    expect(titlesOf(`${warn}include::{x}.adoc[]\n== One`, { files })).toEqual([]);
    expect(titlesOf(`${warn}include::{x}.adoc[opts=optional]\n== One`, { files })).toEqual(['section 1 One']);
    expect(titlesOf(`${warn}include::{a}.adoc[]`, { files })).toEqual(['section 1 A']);
  });

  it('are dropped for an empty target only where lines with a missing attribute are', () => {
    expect(titlesOf(belowEmptyTarget('drop-line'), { files: {} })).toEqual(['section 1 One']);
    for (const policy of ['skip', 'drop', 'warn']) expect(titlesOf(belowEmptyTarget(policy), { files: {} })).toEqual([]);
  });

  it('leave their lines as they are when the indent is below zero', () => {
    expect(shownTextsOf('include::a.adoc[indent=-1]', { files: { 'a.adoc': 'x\n  y' } })).toEqual(['x', '  y']);
    expect(kindsOf('include::a.adoc[indent=-1]\n\nx', { files: { 'a.adoc': '  == x' } })).toEqual(['include', 'blank', 'text']);
    expect(titlesOf('include::a.adoc[indent=-1]', { files: { 'a.adoc': '  == x' } })).toEqual([]);
  });

  it('move the titles of their file', () => {
    const files = { 'a.adoc': '== In\n\ninclude::b.adoc[leveloffset=+1]\n\n== In too', 'b.adoc': '== Deep' };
    expect(titlesOf('include::a.adoc[leveloffset=+1]\n\n== After', { files })).toEqual(['section 2 In', 'section 3 Deep', 'section 2 In too', 'section 1 After']);
    expect(titlesOf(':leveloffset: 1\n\ninclude::b.adoc[leveloffset=3]\n\n== After', { files })).toEqual(['section 4 Deep', 'section 2 After']);
  });

  it('take a part of a file by lines or tags, or with another indent', () => {
    const files = { 'a.adoc': 'one\ntwo\n// tag::t[]\nthree\n// end::t[]\nfour', 'b.adoc': '    x\n      y' };
    expect(shownTextsOf('include::a.adoc[lines=1..2]', { files })).toEqual(['one', 'two']);
    expect(shownTextsOf('include::a.adoc[tag=t]', { files })).toEqual(['three']);
    expect(shownTextsOf('include::a.adoc[tags=!t]', { files })).toEqual(['one', 'two', 'four']);
    expect(shownTextsOf('include::b.adoc[indent=0]', { files })).toEqual(['x', '  y']);
    expect(read('include::b.adoc[indent=0]', { files }).markup[0]?.lines.map(({ place }) => place.from)).toEqual([4, 10]);
    expect(kindsOf('include::a.adoc[lines=9]\n== One', { files })).toEqual(['include', 'title']);
  });

  it('tell the lines they do not take from blank ones', () => {
    const files = { 'a.adoc': 'one\n\n== Two\nthree' };
    expect(read('include::a.adoc[lines=3]', { files }).lines.get('a.adoc')).toEqual(['unread', 'blank', 'title', 'unread']);
    expect(read('include::a.adoc[lines=3]\n\ninclude::a.adoc[lines=1]', { files }).lines.get('a.adoc')).toEqual(['text', 'blank', 'title', 'unread']);
  });

  it('take the directives of a file for what they are by the target, whatever the host calls the file', () => {
    for (const [target, kinds] of [['a.adoc', ['directive', 'skipped', 'directive']], ['a.rb', ['text', 'text', 'text']]]) {
      expect(readStructure(`include::${target}[]`, { file: 'main.adoc', resolveInclude: answerWithId }).lines.get('1234')).toEqual(kinds);
    }
  });

  it('leave the directives of a file that is no AsciiDoc alone', () => {
    expect(shownTextsOf('include::a.rb[]', { files: { 'a.rb': 'ifdef::x[]\na' } })).toEqual(['ifdef::x[]', 'a']);
  });

  it('are none in a comment block or a region that is left out', () => {
    expect(eventsOf('include', '////\ninclude::a.adoc[]\n////\n\nifdef::x[]\ninclude::a.adoc[]\nendif::[]')).toEqual([]);
    expect(shownTextsOf(String.raw`\include::a.adoc[]`)).toEqual(['include::a.adoc[]']);
  });

  it('can open what the file around them closes', () => {
    expect(kindsOf('include::a.adoc[]\n== x\n----\n\n== y', { files: { 'a.adoc': '----' } })).toEqual(['include', 'verbatim', 'fence', 'blank', 'title']);
    expect(eventsOf('unclosed', 'include::a.adoc[]\nx', { files: { 'a.adoc': '----' } })).toMatchObject([{ place: { file: 'a.adoc', line: 1 } }]);
  });

  it('go no deeper than `depth` says', () => {
    const files = { 'a.adoc': 'a\n\ninclude::b.adoc[]', 'b.adoc': 'b\n\ninclude::c.adoc[]', 'c.adoc': 'c' };
    expect(shownTextsOf('include::a.adoc[depth=0]', { files })).toEqual(['a', 'include::b.adoc[]']);
    expect(shownTextsOf('include::a.adoc[depth=1]', { files })).toEqual(['a', 'b', 'include::c.adoc[]']);
    expect(shownTextsOf('include::a.adoc[]', { files })).toEqual(['a', 'b', 'c']);
  });

  it('take none below a `depth` that is no number', () => {
    const files = { 'a.adoc': 'a\n\ninclude::b.adoc[]', 'b.adoc': 'b' };
    expect(shownTextsOf('include::a.adoc[depth=]', { files })).toEqual(['a', 'include::b.adoc[]']);
    expect(shownTextsOf('include::a.adoc[depth=x]', { files })).toEqual(['a', 'include::b.adoc[]']);
  });

  it.each([
    ['tag="a;c"', []], ['tag=a', ['one']], ['tag=!a', ['two']], ['tags="a; c"', ['one']], ['tags=a;c', ['one', 'two']], ['tags="a,c"', ['one', 'two']], ['tags="a,c;x"', ['one']], ['tag=!', ['one', 'two']], ['tags=;', ['one', 'two']], ['tag=,tags=a', ['one', 'two']],
  ])('take `tag` for one name and each of `tags` as it is written: %s', (list, shown) => {
    const files = { 'a.adoc': '// tag::a[]\none\n// end::a[]\n\n// tag::c[]\ntwo\n// end::c[]' };
    expect(shownTextsOf(`include::a.adoc[${list}]`, { files })).toEqual(shown);
  });

  it.each([
    ['2..3', '23'], ['4..', '45'], ['4..-1', '45'], ['1;4', '14'], ['"1,4..5"', '145'], ['"4, 1"', '14'], ['3..;5', '35'], ['4..99', '45'], ['99', ''], ['99..', ''],
    // Asciidoctor waits for the lowest number, so that one no line has keeps out all others.
    ['0..3', ''], ['-1;2', ''], ['x', ''], ['1;x;2', '1'],
    // What asks for no line at all is no question.
    ['3..1', '12345'], ['..3', '12345'],
  ])('take the lines that `lines=%s` asks for', (list, shown) => {
    expect(shownTextsOf(`include::a.adoc[lines=${list}]`, { files: { 'a.adoc': '1\n2\n3\n4\n5' } }).join('')).toBe(shown);
  });

  it('know a tag only before a space or the end of the line', () => {
    const files = { 'a.adoc': '// tag::a[]\none\n// tag::b[]\t\n// end::a[]\u{A0}x\ntwo\n// end::a[] x\nthree', 'b\u{2028}.adoc': 'four' };
    expect(shownTextsOf('include::a.adoc[tag=a]', { files })).toEqual(['one', 'two']);
    expect(shownTextsOf('include::a.adoc[tag=b]', { files })).toEqual([]);
    expect(shownTextsOf('include::b\u{2028}.adoc[]', { files })).toEqual(['four']);
  });

  it('lose the byte order mark their first line starts with', () => {
    const files = { 'a.adoc': '// tag::a[]\n\u{FEFF}== One\n\u{FEFF}== Two\n// end::a[]' };
    expect(titlesOf('include::a.adoc[tag=a]', { files })).toEqual(['section 1 One']);
    expect(titlesOf('include::a.adoc[lines=3]', { files })).toEqual(['section 1 Two']);
    expect(titlesOf('include::a.adoc[]', { files })).toEqual([]);
  });

  it('count a lone carriage return as a line break only in a file they take whole', () => {
    const files = { 'a.adoc': 'x\r\r== One\ry\n\n== Two\r\n' };
    expect(titlesOf('include::a.adoc[]', { files })).toEqual(['section 1 One', 'section 1 Two']);
    expect(titlesOf('include::a.adoc[lines=1..]', { files })).toEqual(['section 1 Two']);
    expect(read('include::a.adoc[lines=2..3]', { files }).lines.get('a.adoc')).toEqual(['unread', 'blank', 'unread', 'unread', 'blank', 'title', 'blank']);
    expect(titlesOf('include::a.adoc[lines=1]\n\n== Three', { files })).toEqual(['section 1 Three']);
  });

  it('leave out the front matter of a file when they are told to', () => {
    const files = { 'a.adoc': '---\nname: x\n---\n:b: 1', 'b.adoc': '+++\nx\n+++\n  b', 'c.adoc': '---\nx' };
    expect(eventsOf('entry', 'include::a.adoc[opts=skip-front-matter]', { files })).toMatchObject([{ name: 'b', place: { line: 4 } }]);
    expect(read('include::a.adoc[opts=skip-front-matter]', { files }).lines.get('a.adoc')).toEqual(['unread', 'unread', 'unread', 'entry']);
    expect(shownTextsOf('include::b.adoc[opts=skip-front-matter,indent=0]', { files })).toEqual(['b']);
    expect(read('include::c.adoc[opts=skip-front-matter]', { files }).lines.get('c.adoc')).toEqual(['break', 'text']);
    expect(eventsOf('entry', 'include::a.adoc[]', { files })).toEqual([]);
  });

  it('are not needed for a document to lose the front matter of its own', () => {
    const text = '---\nname: x\n---\n= One';
    const structure = read(text, { attributes: { 'skip-front-matter': '' } });
    expect(structure.lines.get('main.adoc')).toEqual(['unread', 'unread', 'unread', 'title']);
    expect(structure.attributes.get('front-matter')).toBe('name: x');
  });

  it('count what their target counts once, whatever becomes of them', () => {
    expect(read('include::a{counter:n}.adoc[]\n\n{counter:n}', { files: {} }).shownAttributes.get('n')).toBe('2');
    const structure = readStructure('include::a {counter:n}.adoc[x]\n\n{counter:n}', { file: 'x', resolveInclude: () => 'text' });
    expect(structure.markup.map((text) => text.lines[0])).toMatchObject([{ text: 'link:pass:c[a 1.adoc][role=include,x]', place: { from: 0, to: 30 } }, { text: '{counter:n}' }]);
    expect(structure.shownAttributes.get('n')).toBe('2');
  });

  it('keep the list of the directive alone in the compatibility mode', () => {
    expect(readStructure('A\n=\n\ninclude::b.adoc[x]', { file: 'x', resolveInclude: () => 'text' }).markup.at(-1)?.lines[0]?.text).toBe('link:b.adoc[x]');
  });

  it('keep a last line that holds only blanks', () => {
    for (const [content, expected] of [['para\n   ', 'v'], ['para\n', undefined], ['para', undefined], ['para\n\n', 'v'], ['  ', 'v'], ['para\r\n \r\n', 'v']] as const) {
      expect([content, read('include::a.adoc[]\n:k: v', { files: { 'a.adoc': content } }).attributes.get('k')]).toEqual([content, expected]);
    }
  });

  it('go no deeper than the render allows', () => {
    const files = { 'a.adoc': ':a: 1\ninclude::b.adoc[]', 'b.adoc': ':b: 1' };
    const found = (depth: string, list = ''): string[] => [...read(`include::a.adoc[${list}]`, { files, attributes: { 'max-include-depth': depth }, locked: ['max-include-depth'] }).attributes.keys()].filter((name) => files[`${name}.adoc` as keyof typeof files] !== undefined);
    expect([found('0'), found('x'), found('1'), found('2'), found('2', 'depth=0'), found('1', 'depth=5')]).toEqual([[], [], ['a'], ['a', 'b'], ['a'], ['a']]);
  });

  it('stand for the whole directive in a table where they stay in the text', () => {
    const text = '|===\n|a include\ninclude::d.csv[]\n|===';
    const { markup } = readStructure(text, { file: 'x', resolveInclude: () => 'text' });
    expect(markup[0]?.lines.map(({ place }) => text.slice(place.from, place.to))).toEqual(['a include', 'include::d.csv[]']);
    const data = ',===\ninclude::d.csv[a=1,b]\n,===';
    expect(readStructure(data, { file: 'x', resolveInclude: () => 'text' }).markup.flatMap(({ lines }) => lines.map(({ place }) => data.slice(place.from, place.to)))).toEqual(['include::d.csv[a=1,b]', 'include::d.csv[a=1,b]', 'include::d.csv[a=1,b]']);
  });

  it('name a file by the characters an attribute stands for', () => {
    expect(eventsOf('include', 'include::c{plus}{plus}.adoc[]', { files: { 'c++.adoc': 'x' } })).toMatchObject([{ outcome: 'read' }]);
  });

  it('tell the host which files are open', () => {
    const files: Record<string, string> = { 'a.adoc': '|===\na|\ninclude::b.adoc[]\n|===', 'b.adoc': 'include::c.adoc[]' };
    const asked: string[] = [];
    readStructure('include::a.adoc[]\ninclude::c.adoc[]', {
      file: 'main',
      resolveInclude: (target, from, open) => {
        asked.push(`${target} from ${from} in ${[...open].join(' ')}`);
        return { file: target, content: files[target] ?? '' };
      },
    });
    expect(asked).toEqual(['a.adoc from main in main', 'b.adoc from a.adoc in a.adoc main', 'c.adoc from b.adoc in b.adoc a.adoc main', 'c.adoc from main in main']);
  });

  it.each([
    [{ 'a.adoc': 'include::a.adoc[]' }, ['main', 'a.adoc main', 'a.adoc main', 'a.adoc main']],
    [{ 'a.adoc': 'include::b.adoc[]', 'b.adoc': 'include::a.adoc[]' }, ['main', 'a.adoc main', 'b.adoc a.adoc main', 'a.adoc main']],
  ])('tell the host of the first file as well where others include each other, as in %j', (files: Record<string, string>, expected) => {
    const asked: string[] = [];
    readStructure('include::a.adoc[]', {
      file: 'main',
      resolveInclude: (target, _from, open) => {
        asked.push([...open].join(' '));
        return asked.length === expected.length ? 'missing' : { file: target, content: files[target] ?? '' };
      },
    });
    expect(asked).toEqual(expected);
  });

  it('take the lines of the tags around the end of one that was never opened', () => {
    const files = { 'a.adoc': '// tag::a[]\none\n// tag::c[]\ntwo\n// end::b[]\nthree\n// end::c[]\nfour\n// end::a[]\nfive' };
    expect(shownTextsOf('include::a.adoc[tags=a;b;c]', { files })).toEqual(['one', 'two', 'three', 'four']);
    expect(shownTextsOf('include::a.adoc[tags=a;!c;b]', { files })).toEqual(['one', 'four']);
  });

  it('leave out only front matter that is there', () => {
    expect(titlesOf('include::a.adoc[opts=skip-front-matter]', { files: { 'a.adoc': 'a\n\n== B' } })).toEqual(['section 1 B']);
    expect(read('include::a.adoc[opts=skip-front-matter]', { files: { 'a.adoc': '---\nx: 1\n---\n== B' } }).lines.get('a.adoc')).toEqual(['unread', 'unread', 'unread', 'title']);
  });

  it('give no indent to blank lines', () => {
    const { lines } = read('----\ninclude::a.adoc[indent=2]\n----', { files: { 'a.adoc': '  a\n\n    b' } });
    expect(lines.get('a.adoc')).toEqual(['verbatim', 'blank', 'verbatim']);
    expect(shownTextsOf('[subs=macros]\n----\ninclude::a.adoc[indent=1]\n----', { files: { 'a.adoc': '  a\n\n    b' } })).toEqual([' a', '   b']);
  });

  it('go on in the file around one that leaves a region open, also where a level offset ends', () => {
    const { lines } = read('include::a.adoc[leveloffset=1]\nc\nendif::[]\n\nd', { files: { 'a.adoc': 'a\n\nifdef::x[]\nb' } });
    expect([lines.get('main.adoc'), lines.get('a.adoc')]).toEqual([['include', 'skipped', 'directive', 'blank', 'text'], ['text', 'blank', 'directive', 'skipped']]);
  });

  it('do not count in a file that is neither AsciiDoc nor text, be it in a comment', () => {
    const files = { 'a.rb': '////\ninclude::b.adoc[]\n////\ninclude::b.adoc[]', 'b.adoc': 'b' };
    expect(read('include::a.rb[]', { files }).lines.get('a.rb')).toEqual(['comment', 'comment', 'comment', 'text']);
  });

  it('make a value go on over the level offset the render puts below or above them', () => {
    expect(read(':x: a \\\ninclude::a.adoc[leveloffset=+1]\n\nc', { files: { 'a.adoc': 'b' } }).events[1]).toMatchObject({ type: 'entry', name: 'x', value: 'a :leveloffset: +1', end: { line: 1 } });
    expect(read('include::a.adoc[leveloffset=+1]\n\nc', { files: { 'a.adoc': ':x: a \\' } }).events[1]).toMatchObject({ type: 'entry', name: 'x', value: 'a' });
  });

  it('leave a line in the place of a missing file, which can have an underline', () => {
    const underline = '-'.repeat('Unresolved directive in main.adoc - include::no.adoc[]'.length);
    expect(kindsOf(`include::no.adoc[]\n${underline}\n\na`, { files: {} })).toEqual(['include', 'underline', 'blank', 'text']);
    expect(titlesOf(`include::no.adoc[]\n${underline}\n\na`, { files: {} })).toEqual([]);
  });

  it.each([['ifdef::x[yes]', []], ['ifndef::x[== Yes]', []], ['include::b.adoc[]', ['section 1 B']]])('leave a directive in that line, which counts in an AsciiDoc cell: %j', (directive, titles) => {
    expect(titlesOf(`[cols="1,1a"]\n|===\ninclude::a|${directive}\n|===`, { files: { 'b.adoc': '== B' } })).toEqual(titles);
  });
});
