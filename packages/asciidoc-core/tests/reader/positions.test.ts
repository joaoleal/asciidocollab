import { placeIn } from '../../src/reader';
import { eventsOf, kindsOf, read, titlesOf } from './reading';

/** What every event and piece of markup says and what stands at its place in the text. */
function placed(text: string): Array<readonly [string, string]> {
  const { events, markup } = read(text);
  return [
    ...events.flatMap((event) => (event.type === 'heading' ? [[event.title, text.slice(event.place.from, event.place.to)] as const] : [])),
    ...events.flatMap((event) => (event.type === 'anchor' ? [[event.id, text.slice(event.place.from, event.place.to)] as const] : [])),
    ...markup.flatMap((found) => found.lines).map((line) => [line.text, text.slice(line.place.from, line.place.to)] as const),
  ];
}

const LINES = [
  '\u{1F600} smile', '', '== \u{1F468}\u{200D}\u{1F469} Title [[a\u{E9}]]', '', '[[\u{1F600}b]]', 'text', '', '* item \u{1F600}', '+', 'NOTE: more', '', '> * quoted', '> -- Ada', '',
  '|===', 'a|', '* cell \u{1F600} | other', '|===', '', 'term \u{1F600}:: text', '', 'ifndef::nope[=== One]', '', 'Under', '~~~~~', '', '[quote#c]', '"Said', 'so"', '-- Bo',
];

describe('places', () => {
  it.each([['\n', ''], ['\r\n', ''], ['\r', ''], ['\n', '\u{FEFF}'], ['\r\n', '\u{FEFF}']])('are exact with lines that end in %j after %j', (lineBreak, start) => {
    const text = start + LINES.join(lineBreak);
    const found = placed(text);
    expect(found.length).toBeGreaterThan(20);
    expect(found.filter(([says, stands]) => says !== stands)).toEqual([]);
  });

  it('are those in the file for lines that get a wider indent', () => {
    const content = '  foo {x}\n    bar';
    const { markup } = read('[subs=normal]\n----\ninclude::a.rb[indent=4]\n----', { files: { 'a.rb': content } });
    expect(markup[0]?.lines.map(({ text, place }) => [text, content.slice(place.from, place.to)])).toEqual([['    foo {x}', 'foo {x}'], ['      bar', '  bar']]);
  });

  it('are exact behind an escaped separator in a line that gets a wider indent', () => {
    const content = String.raw`\|b <<r>>`;
    const { markup } = read('|===\n|a\ninclude::a.adoc[indent=4]\n|===', { files: { 'a.adoc': content } });
    const line = markup[0]?.lines[1];
    expect([line?.text, content.slice(line?.place.from, line?.place.to)]).toEqual(['    |b <<r>>', '|b <<r>>']);
  });

  it.each([
    [String.raw`|a \| <<r>>`, '', ''], [String.raw`|\|\| <<r>>`, '', ''], ['"a ""b"" <<r>>"', '[format=csv]\n', ''], [String.raw`|x \| <<r>>`, '', 'indent=4'], ['|  <<r>>', '', 'indent=3'],
  ])('can be found for a part of a text that is not all of its line: %j', (content, above, list) => {
    const { markup } = read(`${above}|===\ninclude::a.adoc[${list}]\n|===`, { files: { 'a.adoc': content } });
    const line = markup.flatMap((text) => text.lines).find(({ text }) => text.includes('<<r>>'));
    if (line === undefined) throw new Error('The text is missing.');
    const start = line.text.indexOf('<<r>>');
    const place = placeIn(line, start, start + 5);
    expect(content.slice(place.from, place.to)).toBe('<<r>>');
  });

  it('are those of the whole line where a reference made the text, and nowhere for blanks an include puts in', () => {
    const [title] = read('[title="{lt}b"]\nx').markup.flatMap((text) => text.lines);
    expect(title && placeIn(title, 1, 2)).toEqual(title?.place);
    const [code] = read('[subs=normal]\n----\ninclude::a.rb[indent=4]\n----', { files: { 'a.rb': 'foo' } }).markup.flatMap((text) => text.lines);
    expect(code && [placeIn(code, 0, 2), placeIn(code, 2, 5)]).toMatchObject([{ from: 0, to: 0 }, { from: 0, to: 1 }]);
  });

  it('are the whole line for an id with an escaped quote', () => {
    expect(eventsOf('anchor', String.raw`[id="a\"b"]`+'\nx')).toMatchObject([{ id: 'a"b', place: { from: 0, to: 11 } }]);
  });

  it('count lines from 1 and leave out the blanks at their ends', () => {
    expect(eventsOf('heading', '\r\n== One  \r\n')).toMatchObject([{ place: { line: 2, from: 5, to: 8 } }]);
  });

  it('do not change what the lines are', () => {
    const kinds = kindsOf(LINES.join('\n'));
    expect(kindsOf(LINES.join('\r\n'))).toEqual(kinds);
    expect(kindsOf(`\u{FEFF}${LINES.join('\r')}`)).toEqual(kinds);
  });

  it('have a line for each in the file, the empty one at its end too', () => {
    expect(kindsOf('')).toEqual(['blank']);
    expect(kindsOf('a\n\n\n')).toEqual(['text', 'blank', 'blank', 'blank']);
  });

  it('take a space that does not break for text', () => {
    expect(kindsOf('\u{A0}\n== One')).toEqual(['text', 'text']);
    expect(titlesOf(' \t\n== One')).toEqual(['section 1 One']);
  });

  it('name the whole line for a title made by a reference', () => {
    const text = ':n: Long title of a chapter\n\n[title="{n}"]\nfoo\n\nmore';
    const title = read(text).markup.flatMap(({ lines }) => lines).find((line) => line.text === 'Long title of a chapter');
    expect(text.slice(title?.place.from, title?.place.to)).toBe('[title="{n}"]');
  });

  it.each([['|===\n|a \\| b \\|* c \\| d\n|===', 'a | b |* c | d'], ['|===\na|\n!===\n!a \\| b \\! c \\| d\n!===\n|===', 'a | b ! c | d']])('stand behind the backslashes a cell leaves out: %j', (text, cell) => {
    const line = read(text).markup[0]?.lines[0];
    expect(line?.text).toBe(cell);
    expect(['b', 'c', 'd'].map((letter) => line && placeIn(line, line.text.indexOf(letter), line.text.indexOf(letter) + 1)).map((place) => text.slice(place?.from, place?.to))).toEqual(['b', 'c', 'd']);
  });

  it('say how often the file was included before', () => {
    const { markup } = read('include::a.adoc[]\n\ninclude::a.adoc[]', { files: { 'a.adoc': '.T\n* a' } });
    expect(markup.map(({ lines }) => [lines[0]?.text, lines[0]?.place.repeat])).toEqual([['T', undefined], ['a', undefined], ['T', 1], ['a', 1]]);
  });
});
