import { readEveryRegion, readStructure } from '../../src/reader';
import { optionsFor, type Surroundings } from './reading';

/** The titles of each reading, and the lines none of them reads. */
function readingsOf(text: string, surroundings?: Surroundings) {
  const { readings, unreadLines } = readEveryRegion(text, optionsFor(surroundings));
  return { titles: readings.map(({ events }) => events.flatMap((event) => (event.type === 'heading' ? [`${event.level} ${event.title}`] : []))), unreadLines };
}

/** The options for a document that includes a file of some lines. */
const withIncluded = (lines: number) => optionsFor({ files: { 'a.adoc': 'text\n'.repeat(lines) } });

describe('reading every conditional region', () => {
  it('takes one reading without any', () => {
    expect(readingsOf('== One')).toEqual({ titles: [['1 One']], unreadLines: [] });
  });

  it('adds a reading with the condition turned round, as a render with other attributes would show it', () => {
    expect(readingsOf('ifdef::x[]\n== One\nendif::[]\nifndef::x[]\n== Two\nendif::[]\n\n== Three')).toEqual({ titles: [['1 Two', '1 Three'], ['1 One', '1 Three']], unreadLines: [] });
  });

  it('reads the text a condition holds on its own line', () => {
    expect(readingsOf('a\n\nifdef::x[== One]\n\nb')).toEqual({ titles: [[], ['1 One']], unreadLines: [] });
  });

  it.each([':x: 1\n\nifdef::x+y[]', ':x: 1\n\nifndef::x,y[]', 'ifdef::x+y[]', 'ifndef::asciidoctor,y[]'])('turns only what keeps %j from being met', (start) => {
    expect(readingsOf(`${start}\n== One\nendif::[]`)).toEqual({ titles: [[], ['1 One']], unreadLines: [] });
  });

  it('turns conditions within a region that is only then read', () => {
    expect(readingsOf('ifdef::x[]\n== One\nifdef::y[]\n=== Two\nendif::[]\nendif::[]')).toEqual({ titles: [[], ['1 One'], ['1 One', '2 Two']], unreadLines: [] });
  });

  it('turns a condition with its text on the line within a region that holds nothing else', () => {
    expect(readingsOf('ifdef::x[]\nifdef::y[== One]\nendif::[]')).toEqual({ titles: [[], ['1 One']], unreadLines: [] });
  });

  it('turns the condition around directives without any text', () => {
    expect(readingsOf('ifdef::x[]\nifdef::y[]\nendif::[]\nendif::[]').unreadLines).toEqual([]);
  });

  it('gives equal comparisons the same answer', () => {
    const { readings, unreadLines } = readEveryRegion('ifeval::["{x}" == "a"]\n----\nendif::[]\ncode\nifeval::["{x}" == "a"]\n----\nendif::[]', optionsFor());
    expect([readings.map(({ events }) => events), unreadLines]).toEqual([[[], []], []]);
  });

  it('turns different comparisons one by one', () => {
    expect(readingsOf('ifeval::["{x}" == "a"]\n== One\nendif::[]\n\nifeval::["{x}" == "b"]\n== Two\nendif::[]').unreadLines).toEqual([]);
  });

  it('turns what an entry sets, and starts from the conditions turned already', () => {
    expect(readingsOf(':x: 1\n\nifndef::x[]\n== One\nendif::[]').titles).toEqual([[], ['1 One']]);
    expect(readingsOf('ifdef::x[== One]', { answers: { x: true } }).titles).toEqual([['1 One']]);
  });

  it('gives an attribute the same answer all through a reading, although entries change it', () => {
    const text = 'ifdef::a[]\n== A\nendif::[]\n\n:a: 1\n\nifndef::a[]\n== B\nendif::[]\n\nifdef::a[]\n== C\nendif::[]';
    expect(readingsOf(text)).toEqual({ titles: [['1 C'], ['1 A', '1 C'], ['1 B']], unreadLines: [] });
  });

  it('says which lines no reading reaches', () => {
    expect(readingsOf('ifdef::x[]\nifndef::x[]\n== One\nendif::[]\nendif::[]').unreadLines).toEqual([3]);
  });

  it('looks for the regions of the file itself alone', () => {
    const files = { 'a.adoc': 'ifdef::y[]\n== In a\nendif::[]' };
    expect(readingsOf('include::a.adoc[]\n\n== One', { files })).toEqual({ titles: [['1 One']], unreadLines: [] });
  });

  it('gives up after some readings', () => {
    const text = [...Array.from({ length: 40 }, (_, index) => `ifdef::x${index}[]\ntext`), ...Array.from({ length: 40 }, () => 'endif::[]')].join('\n');
    const { readings, unreadLines } = readEveryRegion(text, optionsFor());
    expect(readings).toHaveLength(16);
    expect(unreadLines[0]).toBe(32);
  });

  it('reads each variant of a document by itself', () => {
    const { readings, unreadLines } = readEveryRegion('ifdef::a[]\n= One\nendif::[]\nifdef::b[]\n= Two\nendif::[]\n\ntext', optionsFor());
    expect(readings.map((reading) => reading.events.filter((event) => event.type === 'heading').map((event) => event.title))).toEqual([[], ['One'], ['Two']]);
    expect(unreadLines).toEqual([]);
  });

  it('reads the regions of many attributes at once where there are too many to read them one by one', () => {
    const regions = Array.from({ length: 300 }, (_, index) => `ifdef::x${index}[]\na\nendif::[]\nifndef::x${index}[]\nb\nendif::[]`).join('\n');
    const { readings, unreadLines } = readEveryRegion(regions, optionsFor());
    expect([readings.length, unreadLines]).toEqual([17, []]);
  });

  it('reads a long document less often, and still sees each of its regions', () => {
    const regions = Array.from({ length: 10 }, (_, index) => `${'text\n\n'.repeat(1500)}ifdef::x${index}[]\na\nendif::[]`).join('\n');
    const { readings, unreadLines } = readEveryRegion(regions, optionsFor());
    expect([readings.length, unreadLines]).toEqual([5, []]);
  });

  it('reads regions that need opposite answers one after the other', () => {
    const text = ':a: 1\n:b:\n\nifndef::a[]\nx\nendif::[]\n:a!:\nifdef::a[]\ny\nifndef::b[]\nz\nendif::[]\nendif::[]';
    expect(readEveryRegion(text, optionsFor()).unreadLines).toEqual([]);
  });

  it('turns a condition an included file opens and does not close', () => {
    const files = { 'a.adoc': 'ifdef::x[]\n== In', 'b.adoc': 'ifdef::y[]\n== In\nendif::[]' };
    expect(readingsOf('include::a.adoc[]\n\n== One\nendif::[]', { files })).toEqual({ titles: [[], ['1 In', '1 One']], unreadLines: [] });
    expect(readingsOf('include::b.adoc[]\n\nifdef::x[== One]', { files })).toEqual({ titles: [[], ['1 One']], unreadLines: [] });
  });

  it('stops after a number of lines, each counted as often as its file is included', () => {
    const includes = 'include::a.adoc[]\n'.repeat(300);
    const regions = Array.from({ length: 12 }, (_, index) => `ifdef::a${index}[]\nx\nendif::[]\n`).join('');
    expect(readStructure(includes, withIncluded(99)).lineCount).toBe(300 * 100 + 301);
    expect(readEveryRegion(includes + regions, withIncluded(99)).readings.length).toBeLessThan(9);
    expect(readEveryRegion(includes + regions, withIncluded(1999)).readings).toHaveLength(1);
    expect(readEveryRegion(includes + regions, withIncluded(1)).readings).toHaveLength(13);
  });

  it('asks for the opposite of what a condition finds only one region at a time', () => {
    const others = Array.from({ length: 16 }, (_, index) => `ifdef::a${index}[]\nx\nendif::[]\n`).join('');
    const { readings, unreadLines } = readEveryRegion(`${others}ifdef::z[]\ny\nendif::[]\n\n:z: 1\n\nifndef::z[]\nz\nendif::[]`, optionsFor());
    expect(readings).toHaveLength(18);
    expect(readings.slice(16).map(({ answers }) => answers.get('z'))).toEqual([true, false]);
    expect(unreadLines).toEqual([]);
  });

  it('starts with what the document says itself', () => {
    expect(readEveryRegion('ifdef::x[]\na\nendif::[]', { file: 'main.adoc' }).readings.map(({ answers }) => [...answers])).toEqual([[], [['x', true]]]);
  });
});
