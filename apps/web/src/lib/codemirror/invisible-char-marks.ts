/**
 * Marks for characters a reader cannot see: zero-width characters, direction overrides, tag characters,
 * unusual spaces and control codes. A suggested change can hide such a character to make the text a
 * person approves differ from the text the file gets, so every view of a suggestion shows them by name.
 *
 * A marked character is replaced by its name and never drawn itself: a direction override left in place
 * would still reorder the text around it.
 */
import { Decoration, WidgetType } from '@codemirror/view';

/** Class of a drawn mark, styled in `globals.css` for the editor and the cards alike. */
export const INVISIBLE_CHAR_CLASS = 'invisible-char';

/** The characters reviewers meet most, by the short name shown and the full one said in the tooltip. */
const NAMES: ReadonlyMap<number, readonly [short: string, full: string]> = new Map([
  [0x00_0D, ['CR', 'Carriage return']],
  [0x00_A0, ['NBSP', 'No-break space']],
  [0x00_AD, ['SHY', 'Soft hyphen']],
  [0x06_1C, ['ALM', 'Arabic letter mark']],
  [0x20_0B, ['ZWSP', 'Zero-width space']],
  [0x20_0C, ['ZWNJ', 'Zero-width non-joiner']],
  [0x20_0D, ['ZWJ', 'Zero-width joiner']],
  [0x20_0E, ['LRM', 'Left-to-right mark']],
  [0x20_0F, ['RLM', 'Right-to-left mark']],
  [0x20_28, ['LS', 'Line separator']],
  [0x20_29, ['PS', 'Paragraph separator']],
  [0x20_2A, ['LRE', 'Left-to-right embedding']],
  [0x20_2B, ['RLE', 'Right-to-left embedding']],
  [0x20_2C, ['PDF', 'End of directional formatting']],
  [0x20_2D, ['LRO', 'Left-to-right override']],
  [0x20_2E, ['RLO', 'Right-to-left override']],
  [0x20_2F, ['NNBSP', 'Narrow no-break space']],
  [0x20_60, ['WJ', 'Word joiner']],
  [0x20_66, ['LRI', 'Left-to-right isolate']],
  [0x20_67, ['RLI', 'Right-to-left isolate']],
  [0x20_68, ['FSI', 'First strong isolate']],
  [0x20_69, ['PDI', 'End of directional isolate']],
  [0xFE_FF, ['BOM', 'Byte order mark']],
]);

/** Inclusive ranges of the code points that draw nothing, or draw like an ordinary space. */
const INVISIBLE_RANGES: ReadonlyArray<readonly [from: number, to: number]> = [
  [0x00_00, 0x00_08],
  [0x00_0B, 0x00_1F],
  [0x00_7F, 0x00_A0],
  [0x00_AD, 0x00_AD],
  [0x03_4F, 0x03_4F],
  [0x06_1C, 0x06_1C],
  [0x11_5F, 0x11_60],
  [0x17_B4, 0x17_B5],
  [0x18_0B, 0x18_0F],
  [0x20_00, 0x20_0F],
  [0x20_28, 0x20_2F],
  [0x20_5F, 0x20_6F],
  [0x30_00, 0x30_00],
  [0x31_64, 0x31_64],
  [0xFE_00, 0xFE_0F],
  [0xFE_FF, 0xFE_FF],
  [0xFF_A0, 0xFF_A0],
  [0xFF_F0, 0xFF_FB],
  [0x0E_00_00, 0x0E_0F_FF],
];

const ZERO_WIDTH_JOINER = 0x20_0D;
const EMOJI_PRESENTATION = 0xFE_0F;
const PRINTABLE_ASCII_FROM = 0x20;
const PRINTABLE_ASCII_TO = 0x7E;
const PICTOGRAPH = /^\p{Extended_Pictographic}$/u;
const EMOJI_PART = /^[\p{Emoji}\p{Emoji_Modifier}\u{FE0F}]$/u;

/** One stretch of a text: as it is, or one invisible character with the name to show for it. */
export interface TextRun {
  /** The characters of the stretch, exactly as in the text. */
  text: string;
  /** What to show in place of an invisible character; null for text shown as it is. */
  mark: InvisibleMark | null;
}

/** The two names of an invisible character. */
export interface InvisibleMark {
  /** What is drawn, such as `RLO`. */
  label: string;
  /** What the tooltip and a screen reader say, such as `Right-to-left override (U+202E)`. */
  title: string;
}

function isInvisible(codePoint: number): boolean {
  if (codePoint >= PRINTABLE_ASCII_FROM && codePoint <= PRINTABLE_ASCII_TO) return false;
  return INVISIBLE_RANGES.some(([from, to]) => codePoint >= from && codePoint <= to);
}

/** Whether a joiner or presentation character only builds an emoji, where marking it would be noise. */
function buildsEmoji(codePoint: number, before: string, after: string): boolean {
  if (codePoint === EMOJI_PRESENTATION) return EMOJI_PART.test(before);
  return codePoint === ZERO_WIDTH_JOINER && EMOJI_PART.test(before) && PICTOGRAPH.test(after);
}

function markOf(codePoint: number): InvisibleMark {
  const code = `U+${codePoint.toString(16).toUpperCase().padStart(4, '0')}`;
  const [short, full] = NAMES.get(codePoint) ?? [code, 'Invisible character'];
  return { label: short, title: `${full} (${code})` };
}

/**
 * Splits a text into visible stretches and single invisible characters. Tabs and line feeds count as
 * visible, and so do the joiners inside an emoji.
 *
 * @param text - The text to show.
 * @returns The runs, whose texts concatenate back to exactly `text`.
 */
export function splitInvisible(text: string): TextRun[] {
  const runs: TextRun[] = [];
  let start = 0;
  let before = '';
  for (let index = 0; index < text.length; ) {
    const codePoint = text.codePointAt(index) ?? 0;
    const character = String.fromCodePoint(codePoint);
    const next = index + character.length;
    if (isInvisible(codePoint) && !buildsEmoji(codePoint, before, String.fromCodePoint(text.codePointAt(next) ?? 0))) {
      if (index > start) runs.push({ text: text.slice(start, index), mark: null });
      runs.push({ text: character, mark: markOf(codePoint) });
      start = next;
    }
    before = character;
    index = next;
  }
  if (start < text.length) runs.push({ text: text.slice(start), mark: null });
  return runs;
}

function createMark({ label, title }: InvisibleMark): HTMLElement {
  const element = document.createElement('span');
  element.className = INVISIBLE_CHAR_CLASS;
  element.title = title;
  element.setAttribute('role', 'img');
  element.setAttribute('aria-label', title);
  element.textContent = label;
  return element;
}

/**
 * Replaces the characters nobody sees by their names, for where only a string fits.
 *
 * @param text - Text other people wrote.
 * @returns It with each such character named in brackets.
 */
export function nameInvisibleChars(text: string): string {
  return splitInvisible(text)
    .map((run) => (run.mark === null ? run.text : `[${run.mark.label}]`))
    .join('');
}

/**
 * Appends a text to an element as plain text, with its invisible characters named.
 *
 * @param parent - Where the text goes.
 * @param text - The text to show; never read as HTML.
 */
export function appendVisibleText(parent: ParentNode, text: string): void {
  for (const run of splitInvisible(text)) parent.append(run.mark === null ? document.createTextNode(run.text) : createMark(run.mark));
}

/** Draws an invisible character's name where the character stands in the document. */
class InvisibleCharWidget extends WidgetType {
  /**
   * Shows one invisible character.
   *
   * @param mark - The names to show.
   */
  constructor(private readonly mark: InvisibleMark) {
    super();
  }

  /**
   * Lets the editor keep the drawn mark.
   *
   * @param other - The widget drawn before.
   * @returns True when both name the same character.
   */
  eq(other: InvisibleCharWidget): boolean {
    return other.mark.title === this.mark.title;
  }

  /**
   * Draws the name.
   *
   * @returns The element shown for the character.
   */
  toDOM(): HTMLElement {
    return createMark(this.mark);
  }
}

/** A decoration that shows one invisible character of a document by name. */
export interface InvisibleCharDecoration {
  /** Offset of the character. */
  from: number;
  /** Offset just past it. */
  to: number;
  /** Replaces the character on screen; the document keeps it. */
  decoration: Decoration;
}

/**
 * Finds the invisible characters of a stretch of a document and the decorations that name them.
 *
 * @param text - The stretch.
 * @param offset - Where it starts in the document.
 * @returns One decoration per invisible character, in order.
 */
export function invisibleCharDecorations(text: string, offset: number): InvisibleCharDecoration[] {
  const found: InvisibleCharDecoration[] = [];
  let from = offset;
  for (const run of splitInvisible(text)) {
    const to = from + run.text.length;
    if (run.mark !== null) found.push({ from, to, decoration: Decoration.replace({ widget: new InvisibleCharWidget(run.mark) }) });
    from = to;
  }
  return found;
}
