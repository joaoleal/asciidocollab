/** A value in a list of attributes, and where it starts there. */
export interface ListedValue {
  /** Null for a place left empty, as the first in `[,ruby]`. */
  readonly text: string | null;
  /** Where it starts in the list. */
  readonly start: number;
  /** Set where it stands between single quotes, for which the render reads its inline markup. */
  readonly isMarkup?: true;
}

/** What a list of attributes sets: by name, by place (`1`, `2`, …), and each option as `NAME-option`. */
export type ListedAttributes = Map<string, ListedValue>;

const NAME = /[\p{Alphabetic}\p{N}\p{Pc}][\p{Alphabetic}\p{N}\p{Pc}-]*/uy;

/** Goes through a list from left to right, step by step as `AttributeList` of Asciidoctor does. */
class ListScanner {
  private readonly found: ListedAttributes = new Map();
  private at = 0;

  constructor(private readonly text: string) {}

  read(): ListedAttributes {
    if (this.text === '') return this.found;
    for (let place = 1; this.readAttribute(String(place)) && this.at < this.text.length; place++) this.skipComma();
    return this.found;
  }

  /** Reads one attribute; false when nothing can follow it. */
  private readAttribute(place: string): boolean {
    this.skipBlanks();
    const start = this.at;
    const quote = this.text[start];
    if (quote === '"' || quote === "'") {
      this.found.set(place, this.quotedValue(quote));
      return true;
    }
    const name = this.name();
    const blanks = name === null ? 0 : this.skipBlanks();
    if (this.at >= this.text.length) {
      if (name !== null || this.text.trimEnd().endsWith(',')) this.found.set(place, { text: name, start });
      return false;
    }
    const next = this.text.charAt(this.at);
    if (name !== null && next === '=') {
      this.at++;
      this.setNamed(name, this.value());
    } else if (next === ',') {
      this.found.set(place, { text: name, start });
    } else {
      this.at++;
      this.found.set(place, { text: `${name ?? ''}${' '.repeat(blanks)}${next}${this.toComma()}`, start });
    }
    return true;
  }

  private setNamed(name: string, value: ListedValue): void {
    if (value.text === null) return;
    if (name === 'options' || name === 'opts') {
      const options = value.text;
      for (const option of options.includes(',') ? options.replaceAll(' ', '').split(',') : [options]) {
        if (option !== '') this.found.set(`${option}-option`, { text: '', start: value.start });
      }
    } else {
      this.found.set(name, value);
    }
  }

  /** The value behind the equals sign of a named attribute. */
  private value(): ListedValue {
    this.skipBlanks();
    const start = this.at;
    const first = this.text[start];
    if (first === '"' || first === "'") return this.quotedValue(first);
    const text = this.toComma();
    // Asciidoctor takes the bare word for "no value", and leaves the attribute as it was.
    return { text: text === 'None' ? null : text, start };
  }

  /** A value in quotes, or without a closing quote the text up to the comma with its opening one. */
  private quotedValue(quote: string): ListedValue {
    const start = this.at + 1;
    let end = this.text.indexOf(quote, start);
    while (end > start && this.text[end - 1] === '\\') end = this.text.indexOf(quote, end + 1);
    if (end === -1) return { start: this.at, text: this.toComma() };
    this.at = end + 1;
    const text = this.text.slice(start, end).replaceAll(`\\${quote}`, quote);
    return { text, start, ...(quote === "'" && { isMarkup: true }) };
  }

  private name(): string | null {
    NAME.lastIndex = this.at;
    const name = NAME.exec(this.text)?.[0] ?? null;
    this.at += name?.length ?? 0;
    return name;
  }

  private skipBlanks(): number {
    const start = this.at;
    while (this.text[this.at] === ' ' || this.text[this.at] === '\t') this.at++;
    return this.at - start;
  }

  /** Goes to the comma, or the end, and returns the text before it without the blanks at its end. */
  private toComma(): string {
    const comma = this.text.indexOf(',', this.at);
    const text = this.text.slice(this.at, comma === -1 ? undefined : comma);
    this.at += text.length;
    let end = text.length;
    while (text[end - 1] === ' ' || text[end - 1] === '\t') end--;
    return text.slice(0, end);
  }

  /** Goes past the comma. Without one, as behind a closing quote, the text goes on as the next attribute. */
  private skipComma(): void {
    const start = this.at;
    this.skipBlanks();
    if (this.text[this.at] === ',') this.at++;
    else if (this.at < this.text.length) this.at = start;
  }
}

/**
 * Reads a list of attributes, as it stands between the brackets above a block or behind an include.
 *
 * @param text - What stands between the brackets.
 * @returns What it sets.
 */
export function readAttributeList(text: string): ListedAttributes {
  return new ListScanner(text).read();
}

/**
 * What a list sets a name to.
 *
 * @param listed - The list.
 * @param name - The name, or the place as a number.
 * @returns Undefined where the list says nothing of it, or leaves its place empty.
 */
export function textOf(listed: ListedAttributes, name: string): string | undefined {
  return listed.get(name)?.text ?? undefined;
}
