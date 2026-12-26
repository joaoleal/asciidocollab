/** So many attributes may differ from the shared ones before the two are put together. */
const MAX_CHANGES = 64;

/**
 * Attributes of which many copies can be made, as each AsciiDoc cell of a table starts with those of its document. The
 * copies share a map nobody writes to, and each keeps what it has changed since.
 */
export class AttributeValues {
  /** The values set since, and null for the attributes taken away. */
  private changed = new Map<string, string | null>();

  /**
   * Starts with some attributes.
   *
   * @param shared - Their values by name, which stay as they are.
   */
  constructor(private shared: ReadonlyMap<string, string>) {}

  /**
   * Looks for an attribute.
   *
   * @param name - Its name, in small letters.
   * @returns Its value, or undefined where it is not set.
   */
  get(name: string): string | undefined {
    const changed = this.changed.get(name);
    return changed === undefined ? this.shared.get(name) : (changed ?? undefined);
  }

  /**
   * Whether an attribute is set, be it to nothing.
   *
   * @param name - Its name, in small letters.
   * @returns False once it is taken away.
   */
  has(name: string): boolean {
    return this.get(name) !== undefined;
  }

  /**
   * Sets an attribute here, and in none of the copies.
   *
   * @param name - Its name, in small letters.
   * @param value - What it stands for.
   */
  set(name: string, value: string): void {
    this.changed.set(name, value);
  }

  /**
   * Takes an attribute away here, and from none of the copies.
   *
   * @param name - Its name, in small letters.
   */
  delete(name: string): void {
    if (this.shared.has(name)) this.changed.set(name, null);
    else this.changed.delete(name);
  }

  /** Makes another one with the same attributes, which goes its own way from here on. */
  copy(): AttributeValues {
    if (this.changed.size > MAX_CHANGES) {
      this.shared = this.toMap();
      this.changed = new Map();
    }
    const copy = new AttributeValues(this.shared);
    copy.changed = new Map(this.changed);
    return copy;
  }

  /** All attributes that are set, by name. */
  toMap(): ReadonlyMap<string, string> {
    const all = new Map(this.shared);
    for (const [name, value] of this.changed) {
      if (value === null) all.delete(name);
      else all.set(name, value);
    }
    return all;
  }
}
