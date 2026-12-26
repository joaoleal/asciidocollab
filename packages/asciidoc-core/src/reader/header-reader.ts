import { authorAttributes, revisionAttributes, splitAuthors } from './author-and-revision';
import { BlockAttributes } from './block-attributes';
import { withEntities } from './document-attributes';
import type { TitleLine } from './line-grammar';
import type { LineReader } from './line-reader';
import type { DocumentContext, LinesAboveReader } from './lines-above';

/** What the title of a man page is without one. */
const DEFAULT_COMMAND = 'command';

/** The names and the purpose in `name, name - purpose`, or null where one of them is missing (`ManpageNamePurposeRx`). */
function namesAndPurpose(text: string): readonly [string, string] | null {
  const dash = text.indexOf(' - ', 1);
  const names = text.slice(0, dash).trimEnd();
  const purpose = text.slice(dash + 2).trimStart();
  return dash === -1 || names === '' || purpose === '' ? null : [names, purpose];
}

/** What the author line says. */
interface AuthorLine {
  readonly written: ReadonlyMap<string, string>;
  /** The values its names had after it, which an entry above it or the host may have set before. */
  readonly set: ReadonlyMap<string, string>;
}

/** What the header leaves for the body. */
export interface ReadHeader {
  /** What stands above the first block. */
  readonly above: BlockAttributes;
  /** Below a title an abstract may stand by itself. */
  readonly hasTitle: boolean;
}

/** Reads the header of a document: its title, authors, revision and entries. */
export class HeaderReader {
  /**
   * Gets ready for one document.
   *
   * @param context - Its attributes and where to note what is found.
   * @param linesAbove - Reads entries, comments and titles for it.
   */
  constructor(private readonly context: DocumentContext, private readonly linesAbove: LinesAboveReader) {}

  /**
   * Reads the header, or finds that there is none (`Parser.parseDocumentHeader`).
   *
   * @param reader - Stands at the start of the document.
   * @returns What stands above the first block, and whether there is a title.
   */
  read(reader: LineReader): ReadHeader {
    const { attributes } = this.context;
    let above = new BlockAttributes();
    if (reader.skipBlankLines() !== null) this.linesAbove.read(reader, above);
    const title = this.linesAbove.titleAhead(reader, above);
    // A title that the host or an entry above gives is one without a line of its own.
    const hasTitle = Boolean(attributes.get('doctitle'));
    const isTitle = title !== null && title.level + attributes.levelOffset === 0;
    if (isTitle && (above.title !== null || above.style || above.get('style'))) {
      attributes.setFromHeader('authorcount', '0');
      return { above, hasTitle: false };
    }
    if (isTitle) {
      this.readDocumentTitle(reader, title, above);
      above = new BlockAttributes();
    } else {
      this.nameAuthorsWithoutTitle();
    }
    if (attributes.doctype === 'manpage') this.readNameSection(reader, above);
    return { above, hasTitle: isTitle || hasTitle };
  }

  /** Reads the title and the lines right below it. */
  private readDocumentTitle(reader: LineReader, title: TitleLine, above: BlockAttributes): void {
    const { attributes, recorder, isNested } = this.context;
    if (above.id?.place) recorder.add({ type: 'anchor', id: above.id.id, place: above.id.place, isTarget: true, isNested });
    const text = this.linesAbove.readTitle(reader, title, above, 'document', 0);
    const shown = attributes.get('doctitle') || (attributes.substitute(withEntities(text)) ?? '');
    attributes.setFromHeader('doctitle', shown);
    if (title.isUnderlined && !attributes.isLocked('compat-mode')) attributes.setFromHeader('compat-mode', '');
    const separator = above.get('separator');
    if (separator && !attributes.isLocked('title-separator')) attributes.setFromHeader('title-separator', separator);
    for (const name of ['role', 'reftext']) {
      const value = above.get(name);
      if (value) attributes.setFromHeader(name, value);
    }
    this.readLinesBelowTitle(reader);
    // An entry can change the title as attributes show it, but not take it away.
    if (!attributes.get('doctitle')) attributes.setFromHeader('doctitle', shown);
  }

  /** Reads the author line, the revision line and the entries around them (`Parser.parseHeaderMetadata`). */
  private readLinesBelowTitle(reader: LineReader): void {
    const { recorder } = this.context;
    let line: AuthorLine | null = null;
    this.linesAbove.readHeaderEntries(reader);
    if (reader.peek()?.text) {
      const author = reader.take();
      recorder.mark(author, 'author');
      const written = authorAttributes(splitAuthors(author?.text ?? ''), 'line');
      line = { written, set: this.setUnlessSet(written) };
      this.linesAbove.readHeaderEntries(reader);
      const revision = revisionAttributes(reader.peek()?.text ?? '');
      if (reader.peek()?.text && revision !== null) {
        recorder.mark(reader.take(), 'revision');
        this.setUnlessSet(revision);
      }
      this.linesAbove.readHeaderEntries(reader);
      reader.skipBlankLines();
    }
    this.nameAuthors(line);
  }

  /** Sets what the document or the host has not set yet, and returns the values these names have now. */
  private setUnlessSet(found: ReadonlyMap<string, string>): ReadonlyMap<string, string> {
    const { attributes } = this.context;
    for (const [name, value] of found) {
      if (name === 'authorcount' || !attributes.has(name)) attributes.setFromHeader(name, attributes.substitute(withEntities(value)) ?? '');
    }
    return new Map([...found.keys()].map((name) => [name, attributes.get(name) ?? '']));
  }

  /** Names the authors that entries give, unless they only repeat the author line. */
  private nameAuthors(line: AuthorLine | null): void {
    const { attributes } = this.context;
    const isChanged = (name: string): boolean => attributes.get(name) !== line?.set.get(name);
    let found: ReadonlyMap<string, string>;
    if (attributes.has('author') && isChanged('author')) {
      const own = new Map(authorAttributes([attributes.get('author') ?? ''], 'attribute'));
      if (line === null || isChanged('authorinitials')) own.delete('authorinitials');
      found = own;
    } else if (attributes.has('authors') && isChanged('authors')) {
      found = authorAttributes(splitAuthors(attributes.get('authors') ?? ''), 'attribute');
    } else {
      found = authorAttributes(this.numberedAuthors(line), 'attribute');
    }
    if (found.get('authorcount') === '0') {
      if (line === null) attributes.setFromHeader('authorcount', '0');
      return;
    }
    for (const [name, value] of found) attributes.setFromHeader(name, value);
    const email = attributes.get('email_1');
    if (email !== undefined && !attributes.has('email')) attributes.setFromHeader('email', email);
  }

  /** The authors as entries like `author_2` leave them, or none when no such entry changes the author line. */
  private numberedAuthors(line: AuthorLine | null): string[] {
    const { attributes } = this.context;
    const authors: string[] = [];
    let isChanged = false;
    for (let number = 1; attributes.has(`author_${number}`); number++) {
      const name = attributes.get(`author_${number}`) ?? '';
      const isWritten = name === line?.written.get(`author_${number}`);
      isChanged ||= !isWritten;
      const parts = ['firstname', 'middlename', 'lastname'].map((part) => line?.written.get(`${part}_${number}`)?.replaceAll(' ', '_') ?? '');
      authors.push(isWritten ? parts.filter((part) => part !== '').join(' ') : name);
    }
    return isChanged ? authors : [];
  }

  /** Names the authors of a document without a title, which only the host or an entry can do. */
  private nameAuthorsWithoutTitle(): void {
    const { attributes } = this.context;
    const author = attributes.get('author');
    const found = new Map(authorAttributes(author ? [author] : splitAuthors(attributes.get('authors') ?? ''), 'attribute'));
    if (author && attributes.get('authorinitials')) found.delete('authorinitials');
    for (const [name, value] of found) attributes.setFromHeader(name, value);
  }

  /**
   * Reads the first section of a man page, which gives its name and purpose and is no section to the render
   * (`Parser.parseManpageHeader`). Anything else that stands there is read again as the body.
   */
  private readNameSection(reader: LineReader, above: BlockAttributes): void {
    const { attributes, recorder } = this.context;
    const title = attributes.get('doctitle') ?? '';
    const open = title.endsWith(')') ? title.indexOf('(', 1) : -1;
    const fallback = attributes.get('docname') || DEFAULT_COMMAND;
    attributes.setFromHeader('mantitle', open === -1 ? title || fallback : (attributes.substitute(title.slice(0, open).trimEnd()) ?? '').toLowerCase());
    attributes.setFromHeader('manvolnum', open === -1 ? '1' : title.slice(open + 1, -1).trim());
    const name = attributes.get('manname');
    if (name && attributes.get('manpurpose')) {
      if (!attributes.has('manname-title')) attributes.setFromHeader('manname-title', 'Name');
      attributes.setFromHeader('mannames', name);
      return;
    }
    reader.skipBlankLines();
    const point = recorder.checkpoint();
    const goBack = reader.save();
    this.linesAbove.read(reader, above);
    const heading = this.linesAbove.titleAhead(reader, new BlockAttributes());
    if (heading?.level === 1 && this.readsNameAndPurpose(reader, heading)) return;
    recorder.goBackTo(point);
    goBack();
    if (heading === null || heading.level === 1) for (const kept of ['manname', 'mannames']) attributes.setFromHeader(kept, fallback);
  }

  private readsNameAndPurpose(reader: LineReader, heading: TitleLine): boolean {
    const { attributes, recorder, isNested } = this.context;
    const title = this.linesAbove.readTitle(reader, heading, new BlockAttributes(), 'name', Math.max(0, 1 + attributes.levelOffset));
    reader.skipBlankLines();
    const { lines, comments } = reader.takeUntil({});
    const found = namesAndPurpose(lines.map((line) => line.text.trimStart()).join(' '));
    if (found === null) return false;
    const [names, purpose] = found;
    recorder.markAll(lines, 'text');
    recorder.markAll(comments, 'comment');
    recorder.addMarkup(lines, ['attributes'], isNested);
    const commands = (attributes.substitute(names) ?? '').split(',').map((name) => name.trimStart());
    if (!attributes.has('manname-title')) attributes.setFromHeader('manname-title', title);
    attributes.setFromHeader('manname', commands[0] ?? '');
    attributes.setFromHeader('mannames', commands.join(','));
    attributes.setFromHeader('manpurpose', attributes.substitute(purpose) ?? '');
    return true;
  }
}
