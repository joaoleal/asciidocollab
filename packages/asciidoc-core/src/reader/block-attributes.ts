import { readAttributeList, type ListedAttributes, type ListedValue } from './attribute-list';
import type { DocumentAttributes, StoredAttribute } from './document-attributes';
import type { BlockAnchor } from './line-grammar';
import { partOf, type SourceLine } from './source-line';
import { placeOf, type Place } from './structure';

/** An id and where it stands, which is null for a line the reader made up. */
export interface PlacedId {
  /** What a cross reference names. */
  readonly id: string;
  /** The characters of the id in its file. */
  readonly place: Place | null;
}

/** A value in a list, with the place of the whole line unless its characters stand there as they are. */
function valueIn(line: SourceLine, start: number | null, value: string): SourceLine {
  const part = start === null ? null : partOf(line, start, start + value.length);
  return part?.text === value ? part : { text: value, file: line.file, number: line.number, from: line.from, span: line.text.length };
}

/** What the lines above a block say about it, collected until the block is read. */
export class BlockAttributes {
  /** The first word of the attribute lists above the block, which can make it one of another kind. */
  style: string | null = null;
  id: PlacedId | null = null;
  /** The line of the title, from the title on. */
  title: SourceLine | null = null;
  /** The entries among the lines, which count for shown text from this block on. */
  readonly entries: StoredAttribute[] = [];
  private readonly listed: ListedAttributes = new Map();
  /** The values in single quotes, by name and place. */
  private readonly markup = new Map<string, SourceLine>();

  /** Everything the lists set, by name and place. */
  get values(): ListedAttributes {
    return this.listed;
  }

  /** What the lists give a name, or undefined. */
  get(name: string): string | undefined {
    return this.listed.get(name)?.text ?? undefined;
  }

  /**
   * Who a quotation is from and where it was said, as far as the render reads inline markup in it.
   *
   * @param hasPlaces - Whether the second and third value of a list say it too, as below the style of a quotation.
   * @returns The lines, for a value in single quotes each.
   */
  attribution(hasPlaces: boolean): readonly SourceLine[] {
    return [['2', 'attribution'], ['3', 'citetitle']].flatMap(([place = '', name = '']) => this.markup.get(hasPlaces && this.get(place) !== undefined ? place : name) ?? []);
  }

  /** Forgets all but the entries, as after a comment block. */
  clear(): void {
    this.style = null;
    this.id = null;
    this.title = null;
    this.listed.clear();
    this.markup.clear();
  }

  /**
   * Adds an attribute list to those above it (`Parser.parseBlockMetadataLine`). What it sets replaces what was set
   * before; without a style of its own the one before stays.
   *
   * @param line - The line it stands on.
   * @param start - Where the text between the brackets starts.
   * @param written - That text.
   * @param attributes - The attributes the list can refer to.
   */
  addList(line: SourceLine, start: number, written: string, attributes: DocumentAttributes): void {
    const text = attributes.substitute(written) ?? '';
    // Once a reference is replaced, no place in the list is one in the file any more.
    const at = text === written ? start : null;
    const listed = this.addValues(line, at, text);
    const first = listed.get('1');
    if (first === undefined) return;
    const before = this.style;
    this.style = first.text;
    if (first.text) this.style = this.readShorthand(line, at, first) ?? before;
  }

  /**
   * Adds what stands between the brackets of a block macro, which can give it an id and a title.
   *
   * @param line - The line it stands on.
   * @param start - Where that text starts.
   * @param written - The text.
   * @param attributes - The attributes it can refer to.
   */
  addMacroList(line: SourceLine, start: number, written: string, attributes: DocumentAttributes): void {
    const text = attributes.substitute(written) ?? '';
    this.addValues(line, text === written ? start : null, text);
  }

  private addValues(line: SourceLine, start: number | null, text: string): ListedAttributes {
    const listed = readAttributeList(text);
    for (const [name, value] of listed) {
      this.listed.set(name, value);
      if (value.isMarkup && value.text) this.markup.set(name, valueIn(line, start === null ? null : start + value.start, value.text));
      else this.markup.delete(name);
    }
    const id = listed.get('id');
    if (id !== undefined) this.setId(line, start === null ? null : start + id.start, id.text ?? '');
    const title = listed.get('title')?.text;
    if (title !== undefined) this.title = title ? valueIn(line, start === null ? null : start + (listed.get('title')?.start ?? 0), title) : null;
    return listed;
  }

  /**
   * Takes in an anchor above the block, with the text it gives to references.
   *
   * @param line - The line it stands on.
   * @param anchor - What it says.
   * @param attributes - The attributes that text can refer to.
   */
  setAnchor(line: SourceLine, { id, reference }: BlockAnchor, attributes: DocumentAttributes): void {
    this.setId(line, 2, id);
    if (reference !== '') this.listed.set('reftext', { text: attributes.substitute(reference) ?? '', start: 0 });
  }

  /**
   * Gives the block an id, or with an empty one takes the id away.
   *
   * @param line - The line it stands on.
   * @param start - Where it stands, or null where an attribute reference made it.
   * @param id - What a cross reference is to name.
   */
  setId(line: SourceLine, start: number | null, id: string): void {
    this.id = id === '' ? null : { id, place: start !== null && line.text.startsWith(id, start) ? placeOf(line, start, start + id.length) : placeOf(line) };
  }

  /** The style in `style#id.role%option`; sets the id, the roles and the options (`Parser.parseStyleAttribute`). */
  private readShorthand(line: SourceLine, start: number | null, value: ListedValue): string | null {
    const text = value.text ?? '';
    if (text.includes(' ') || !/[.#%]/.test(text)) return text;
    let style: string | null = null;
    const roles: string[] = [];
    for (const { 0: whole, 1: mark = '', 2: part = '', index } of text.matchAll(/([.#%]?)([^.#%]*)/g)) {
      if (part === '') continue;
      const at = value.start + index + 1;
      if (mark === '') style = whole;
      if (mark === '#') this.setId(line, start === null ? null : start + at, part);
      if (mark === '.') roles.push(part);
      if (mark === '%') this.listed.set(`${part}-option`, { text: '', start: at });
    }
    if (roles.length > 0) this.listed.set('role', { text: [this.get('role') ?? '', ...roles].filter((role) => role !== '').join(' '), start: value.start });
    return style;
  }
}
