import { unclosedBlocks, type ReadOptions } from '../../src/reader';
import { optionsFor, type Surroundings } from './reading';

/** The lines of the fences that open the blocks. */
const linesOf = (text: string, surroundings?: Surroundings, more?: Partial<ReadOptions>): number[] => unclosedBlocks(text, { ...optionsFor(surroundings), ...more }).map((place) => place.line);

/** A region of its own around a text. */
const region = (condition: string, text: string): string => `${condition}\n${text}\nendif::[]`;

describe('the blocks that are never closed', () => {
  it('finds those the render reads, in order', () => {
    expect(linesOf('====\na\n====\n\n====\n\n----\na')).toEqual([5, 7]);
  });

  it('takes the render at its word where a fence stands in a region it leaves out', () => {
    expect(linesOf(`----\nsome code\n${region('ifdef::x[]', '----')}`)).toEqual([1]);
    expect(linesOf(`----\nsome code\n${region('ifdef::x[]', '----')}`, { attributes: { x: '' } })).toEqual([]);
  });

  it('finds one in a region the render leaves out', () => {
    expect(linesOf(region('ifdef::x[]', '----\nsome code'))).toEqual([2]);
    expect(linesOf(region('ifdef::x[]', '----\nsome code\n----'))).toEqual([]);
  });

  it.each([
    ['ifdef::x[]', 'ifdef::y[]'],
    ['ifdef::backend-pdf[]', 'ifndef::backend-html5[]'],
    ['ifdef::backend-pdf[]', 'ifeval::["{backend}" == "pdf"]'],
    ['ifdef::x[]', 'ifdef::y[]\nifdef::z[]'],
  ])('takes a block for closed whose fences stand below %j and %j', (first, second) => {
    const nested = second.includes('\n') ? '\nendif::[]' : '';
    expect(linesOf(`${region(first, '====')}\ntext\n${region(second, '====')}${nested}`, { attributes: { 'backend-html5': '', backend: 'html5' } })).toEqual([]);
  });

  it('takes a block for closed when the fence that opens it stands in a region above', () => {
    const text = `${region('ifdef::backend-pdf[]', '----')}\nsome code\n${region('ifndef::backend-html5[]', '----')}\n\n${region('ifdef::x[]', '====\na\n====')}`;
    expect(linesOf(text, { attributes: { 'backend-html5': '', backend: 'html5' } })).toEqual([]);
  });

  it('takes a block for closed though another region needs the opposite of what its own does', () => {
    const own = `ifdef::x[]\n${region('ifndef::y[]', '....')}\nendif::[]`;
    expect(linesOf(`${own}\nsome code\n${region('ifdef::y[]', 'text')}\n${region('ifdef::z[]', '....')}`)).toEqual([]);
  });

  it('takes a block for closed by a fence in a file another region includes', () => {
    const files = { 'end.adoc': '----\n' };
    expect(linesOf(`${region('ifdef::x[]', '----')}\nsome code\n${region('ifdef::y[]', 'include::end.adoc[]')}`, { files })).toEqual([]);
  });

  it('finds a block that no region closes, however many have blocks of their own', () => {
    const others = ['a', 'b', 'c'].map((name) => region(`ifdef::${name}[]`, '----\nsome code\n----')).join('\n\n');
    expect(linesOf(`${others}\n\n${region('ifdef::x[]', '----\nsome code')}\n\n${others}`)).toEqual([20]);
  });

  it.each([
    'ifdef::a[----]\nsome code\n\nifdef::b[----]',
    'ifdef::a[]\n----\nendif::[]\nsome code\nifdef::b[----]',
    'ifdef::a[]\n----\nendif::[]\nsome code\n\nifdef::b[]\ninclude::end.adoc[indent=0]\nendif::[]',
    'ifdef::a[]\n----\nendif::[]\nsome code\ninclude::condition.adoc[]',
  ])('takes a block for closed by a fence that is one only once its line is read, as in %j', (text) => {
    expect(linesOf(text, { files: { 'end.adoc': '  ----', 'condition.adoc': 'ifdef::c[]\n----\nendif::[]' } })).toEqual([]);
  });

  it('finds a block among many regions, whatever blocks the others have', () => {
    const regions = Array.from({ length: 15 }, (_, index) => region(`ifdef::a${index}[]`, index % 7 === 0 ? '====\nsome code\n====' : 'text')).join('\n\n');
    expect(linesOf(`${region('ifdef::x[]', '====\nsome code')}\n\n${regions}`)).toEqual([2]);
  });

  it.each(['....\n----\n....\n\n', 'Abcd\n----\n\n', 'include::tagged.adoc[tag=a]\n\n', '----\nx\n----\n\n'])('finds a block of a region below %j', (above) => {
    const files = { 'tagged.adoc': '// tag::a[]\ntext\n// end::a[]\n\n----\nx\n----' };
    const line = above.split('\n').length + 1;
    expect(linesOf(`${above}${region('ifdef::x[]', '----\nsome code')}\n\n${region('ifdef::b[]', '----\nx\n----')}`, { files })).toEqual([line]);
  });

  it('blames the fence in a region for what it does to the blocks below', () => {
    const below = '\n\n----\nsome text\n----\n\ntext';
    expect(linesOf(`${region('ifdef::x[]', '----\nsome code')}${below}`)).toEqual([2]);
    expect(linesOf(`----\none\n----\n\n${region('ifdef::x[]', '----\na\n----\n\n----\nb')}${below}`)).toEqual([10]);
    expect(linesOf(`${region('ifdef::x[]', '----\nsome code\n----')}${below}`)).toEqual([]);
  });

  it.each(['// ----\n\n', '////\n----\n////\n\n'])('takes no fence in a comment for one, as in %j', (comment) => {
    const below = '\n\n----\nx\n----\n\ntext';
    const line = comment.split('\n').length + 1;
    expect(linesOf(`${region('ifdef::x[]', `${comment}----\nsome code`)}${below}`)).toEqual([line]);
    expect(linesOf(`${comment}${region('ifdef::x[]', '----\nsome code')}${below}`)).toEqual([line]);
    expect(linesOf(region('ifdef::x[]', '////\nnote'))).toEqual([2]);
  });

  it('finds a block of a region next to one that is open whatever the regions hold', () => {
    const inSidebar = '****\n----\nx\n****';
    const inRegion = region('ifdef::x[]', '----\nsome code');
    expect(linesOf(`include::a.adoc[]\n\n${inRegion}`, { files: { 'a.adoc': inSidebar } })).toEqual([4]);
    expect(linesOf(`${inSidebar}\n\n${inRegion}\n\n----\nx\n----`)).toEqual([2, 7]);
    expect(linesOf(`----\nsome code\n\n${inRegion}`)).toEqual([1]);
  });

  it('blames a fence for a block of another kind that is open because of it', () => {
    expect(linesOf(`${region('ifdef::draft[]', '....\nsome note')}\n\n....\n$ cat a.adoc\n----\nx\n....\n\ntext`)).toEqual([2]);
    expect(linesOf(`${region('ifdef::draft[]', '////\nsome note')}\n\n////\n----\nx\n////\n\ntext`)).toEqual([2]);
    expect(linesOf(`....\nsome code\n${region('ifdef::draft[]', '....')}\n----\nx\n....\n\ntext`)).toEqual([4]);
  });

  it('does not take the fences of a table or of an included file for those of another block', () => {
    expect(linesOf(`${region('ifdef::x[]', '====\nsome text\n\n|====\n|a\n|====')}\n\n====\nz\n====`)).toEqual([2]);
    const files = { 'end.adoc': 'some code\n----' };
    expect(linesOf(`----\ninclude::end.adoc[]\n\n${region('ifdef::x[]', '----\na\n----\n\n----\nb')}\n\n----\nz\n----`, { files })).toEqual([9]);
    const inOther = { 'b.adoc': '----\na\n----\n' };
    expect(linesOf(`${region('ifdef::x[]', '----\nsome code')}\n\ninclude::b.adoc[]\n\n----\nz\n----`, { files: inOther })).toEqual([2]);
    expect(linesOf(`${region('ifdef::x[]', 'include::c.adoc[]')}\n\n----\nz\n----`, { files: { 'c.adoc': '----\nsome code' } })).toEqual([]);
  });

  it('finds a block that a fence of an included file closes, which leaves one open there', () => {
    const files = { 'a.adoc': '====\nx\n====', 'b.adoc': 'some text\n\ninclude::a.adoc[]', 'end.adoc': 'x\n====', 'open.adoc': '====\nx' };
    expect(linesOf('====\nsome text\n\ninclude::a.adoc[]\n\ntext', { files })).toEqual([1]);
    expect(linesOf('====\nsome text\n\ninclude::b.adoc[]\n\ntext', { files })).toEqual([1]);
    expect(linesOf('====\ninclude::end.adoc[]\n\ninclude::open.adoc[]', { files })).toEqual([]);
    expect(linesOf('====\nx\n====\n\ninclude::a.adoc[]\n\ninclude::a.adoc[]', { files })).toEqual([]);
    expect(linesOf('====\nsome text\n\ninclude::a.adoc[]\n\ninclude::a.adoc[]', { files })).toEqual([1]);
    expect(linesOf(`include::a.adoc[]\n\n${region('ifdef::x[]', '====\nsome text')}\n\ninclude::a.adoc[]`, { files })).toEqual([4]);
  });

  it('takes of an included file only what the render does to tell where a block is left open', () => {
    const files = {
      'conditions.adoc': 'ifdef::html[]\n----\nendif::[]\nz\nifdef::html[]\n----\nendif::[]',
      'part.adoc': '\u{FEFF}// tag::t[]\n----\nz\n----\n// end::t[]\n\n----\nunfinished',
    };
    expect(linesOf(':html:\n\n----\nsome code\n\ninclude::conditions.adoc[]', { files })).toEqual([3]);
    expect(linesOf('----\nsome code\n\ninclude::part.adoc[tag=t]', { files })).toEqual([1]);
    expect(linesOf('----\nsome code\n\ninclude::part.adoc[lines=2..4]', { files })).toEqual([1]);
    expect(linesOf('----\nsome code\n\ninclude::a.adoc[]', { files: { 'a.adoc': '\u{FEFF}----\nz\n----' } })).toEqual([1]);
  });

  it('tells apart the times a file is included', () => {
    const closed = '----\nb\n----';
    const files = { 's.adoc': `// tag::x[]\nlong text\n// end::x[]\n// tag::y[]\n${closed}\n// end::y[]` };
    expect(linesOf(`${closed}\n\ninclude::s.adoc[tag=x]\n\n${region('ifdef::a[]', '----\nsome code')}\n\n${closed}\n\ninclude::s.adoc[tag=y]`, { files })).toEqual([8]);
  });

  it('blames no fence for a block that an included file leaves open', () => {
    const files = { 'open.adoc': '----\nsome code\n', 'closed.adoc': '----\nz\n----' };
    expect(linesOf('include::open.adoc[]\n\n----\nz\n----', { files })).toEqual([]);
    expect(linesOf('include::closed.adoc[]\n\n----\nz', { files })).toEqual([3]);
    expect(linesOf('include::open.adoc[]\n----\n\n----\nz\n----\n\n====\nx', { files })).toEqual([8]);
    expect(linesOf('include::table.adoc[]\n[verse]\n a line\n|===\n\n****\nx', { files: { 'table.adoc': '|===\n|a' } })).toEqual([6]);
  });

  it('finds a block next to a sample that has a fence too many', () => {
    const files = { 'out.txt': 'Name of the person\n----\nAda Lovelace', 'odd.adoc': 'a long name\n----\na longer text' };
    expect(linesOf('----\ninclude::out.txt[]\n----\n\ntext', { files })).toEqual([3]);
    expect(linesOf('----\ninclude::odd.adoc[]\n----\n\ntext', { files })).toEqual([]);
    expect(linesOf(`${region('ifdef::x[]', '----\ninclude::odd.adoc[]\n----')}\n\ntext`, { files })).toEqual([]);
  });

  it('finds a block in a long document with many regions', () => {
    for (const condition of ['ifndef', 'ifdef']) {
      const others = Array.from({ length: 100 }, (_, index) => `${region(`${condition}::f${index}[]`, '----\nsome code\n----')}\n${'\na line'.repeat(50)}`);
      expect(linesOf([region('ifdef::x[]', '----\nsome code'), ...others].join('\n\n'))).toEqual([2]);
    }
  });

  it('finds a block of a region where files are included again', () => {
    const files = { 'a.adoc': '----\na\n----' };
    expect(linesOf(`include::a.adoc[]\n\n${region('ifdef::x[]', '====\nsome text')}\n\n----\nz\n\ninclude::a.adoc[]`, { files })).toEqual([4, 8]);
    expect(linesOf(`${region('ifdef::x[]', 'include::a.adoc[]')}\n\ninclude::a.adoc[]\n\n${region('ifdef::x[]', '----\nsome code')}\n\n----\nb\n----`, { files })).toEqual([8]);
  });

  it('looks for a fence in a region with the opposite condition of one that is read', () => {
    const text = `${region('ifdef::x[]', '----\nsome code')}\n\n${region('ifdef::pdf[]', '----\na\n----')}\n\n${region('ifndef::pdf[]', '----')}`;
    expect(linesOf(text, { attributes: { pdf: '' } })).toEqual([]);
  });

  it('blames another fence where the most likely one is closed without it', () => {
    const variants = `${region('ifdef::pdf[]', '[.wide]\n----')}\n${region('ifndef::pdf[]', '----')}\nsome code\n----`;
    expect(linesOf(`${region('ifndef::pdf[]', '----\na note')}\n\n${variants}`, { attributes: { pdf: '' } })).toEqual([2]);
    expect(linesOf(`${region('ifdef::a[]', '----\na note')}\n\n${region('ifdef::b[]', '....\n$ cat a\n----\n....')}`)).toEqual([2]);
  });

  it('knows the fence in the text of a condition in an included file', () => {
    const files = { 'a.adoc': 'ifdef::q[====]\nx\n====', 'odd.adoc': 'n\nifdef::q[----]\nm' };
    expect(linesOf(':q:\n\n====\nz\n\ninclude::a.adoc[]', { files })).toEqual([3]);
    expect(linesOf(':q:\n\n----\ninclude::odd.adoc[]\n----\n\ntext', { files })).toEqual([]);
  });

  it('blames no fence that stands for another one of the render', () => {
    const variants = `${region('ifdef::a[]', '[.x]\n--')}\n${region('ifndef::a[]', '--')}\nsome text\n--`;
    const rest = `${region('ifndef::a[]', '----\nsome code')}\n\n${region('ifndef::a[]', '////\n....\n----\n////')}`;
    expect(linesOf(`${variants}\n\n${rest}`, { attributes: { a: '' } })).toEqual([12]);
  });

  it('blames no fence of a block that its region closes', () => {
    const closed = '----\nsome code\n----';
    expect(linesOf(`${region('ifdef::x[]', `${closed}\n\n====\nsome note`)}\n\n....\nsome text\n\n====\nother words\n====\n....`)).toEqual([6]);
    expect(linesOf(`${region('ifdef::a[]', '----\nsome code')}\n\n${region('ifdef::b[]', closed)}\n\n${closed}`)).toEqual([2]);
  });

  it('finds a block above an included file whose fences stand in a listing', () => {
    const files = { 'b.adoc': 'To write an example:\n\n----\n====\nA note.\n====\n----', 'open.adoc': '----\nleft open', 'closed.adoc': '----\nmore code\n----' };
    expect(linesOf('====\nsome text\n\ninclude::b.adoc[]', { files })).toEqual([1]);
    expect(linesOf('include::open.adoc[]\n\n----\nsome code\n----\n\ninclude::closed.adoc[]', { files })).toEqual([]);
  });

  it('looks for a fence in a region that an included file starts', () => {
    for (const start of ['ifndef::pdf[]', 'include::if.adoc[]']) {
      const text = `====\nsome a\n\n${region('ifdef::draft[]', '====')}\n\nsome text\n\n${start}\n====\nendif::[]`;
      expect(linesOf(text, { files: { 'if.adoc': 'ifndef::pdf[]' } })).toEqual([]);
    }
  });

  it('blames no fence of a region that closes what is open below an include that is not known', () => {
    const text = `include::u.adoc[]\n\n----\nsome code\n\n${region('ifdef::x[]', '----\nz\n----')}\n\ntext`;
    expect(linesOf(text, {}, { resolveInclude: () => 'unavailable' })).toEqual([3]);
  });

  it('blames no fence of a region that closes what the render leaves open', () => {
    const text = `${region('ifndef::a[]', '====\nx')}\n\n${region('ifdef::a[]', '[.x]\n====')}\n${region('ifndef::a[]', '====')}\nx\n====\n\n////\n....\n////`;
    expect(linesOf(text, { attributes: { b: '' } })).toEqual([14]);
  });

  it('takes one of two first fences for a variant of the other', () => {
    const variants = `${region('ifdef::html[]', '[source,ruby]\n----')}\n${region('ifdef::pdf[]', '[source]\n----')}\nputs 1\n----`;
    expect(linesOf(variants, { attributes: { html: '' } })).toEqual([]);
    expect(linesOf(variants, { attributes: { html: '', pdf: '' } })).toEqual([10]);
  });

  it('finds a block in a region that only a region with the opposite condition could close', () => {
    expect(linesOf(`${region('ifdef::x[]', '====')}\ntext\n${region('ifndef::x[]', '====\na\n====')}`)).toEqual([2]);
  });

  it('is sure below an include whose text is not known only where no condition matters', () => {
    const unknown: Partial<ReadOptions> = { resolveInclude: () => 'unavailable' };
    expect(linesOf(`include::a.adoc[]\n\n----\nsome code\n${region('ifdef::x[]', '----')}`, {}, unknown)).toEqual([]);
    expect(linesOf('include::a.adoc[]\n\n----\nsome code', {}, unknown)).toEqual([3]);
    expect(linesOf('----\ninclude::a.adoc[]', {}, unknown)).toEqual([1]);
  });

  it('leaves out those of included files, which have other places', () => {
    expect(linesOf('include::a.adoc[]', { files: { 'a.adoc': '\n----\na' } })).toEqual([]);
  });

  it('blames nothing in the file for a block of an included one that starts in the header', () => {
    expect(linesOf('= Guide\ninclude::a.adoc[]\n\ntext', { files: { 'a.adoc': '====\nx\n====' } })).toEqual([]);
  });

  it.each([
    ['a revision', `= Doc\nAna\n${region('ifdef::x[]', 'v1')}\n--\n\ntext`],
    ['text below another block', `----\na\n----\nb\n${region('ifdef::x[]', '')}\n--\n\nc`],
    ['a line of a verse', `[verse]\na\n\`\`\`js\n${region('ifdef::x[]', '')}\n\`\`\`\n\ntext`],
  ])('does not blame a fence the render reads as %s', (_, text) => {
    expect(linesOf(text)).toEqual([]);
  });

  it('blames the fence the render leaves open, and none in it that only a region makes one', () => {
    expect(linesOf(`====\n[literal]\na\n${region('ifdef::x[]', '')}\n--\nb`)).toEqual([1]);
  });

  it('says nothing of a region where it would take too long to try all others', () => {
    const regions = Array.from({ length: 14 }, (_, index) => region(`ifdef::a${index}[]`, '----\n===='));
    const text = `include::big[]\n\n${regions.join('\n')}`;
    expect(linesOf(text, { files: { big: 'x\n' } })).toEqual(regions.map((_, index) => 4 + 4 * index));
    expect(linesOf(text, { files: { big: 'x\n'.repeat(8000) } })).toEqual([]);
  });
});
