import { MAX_INCLUDE_DEPTH, MAX_INCLUDE_EXPANSIONS, MAX_INCLUDED_CHARACTERS, holdsDirectives } from '../extraction/include-selectors';
import { readAttributeList, type ListedAttributes } from './attribute-list';
import { decideCondition, isWellFormed, type ConditionAnswers } from './conditions';
import { withCharacters, type DocumentAttributes } from './document-attributes';
import { includedLines } from './included-lines';
import { canBeUnderlined, directiveOf, type Directive } from './line-grammar';
import type { LineSource } from './line-reader';
import { linesOf, partOf, type SourceLine } from './source-line';
import { placeOf, type IncludeEvent, type StructureRecorder } from './structure';

/** What the host knows about the target of an include. `file` is the name its lines are given, which can be any. */
export type IncludeAnswer =
  | { readonly file: string; readonly content: string }
  /** There is no such file, which the render says in the text. */
  | 'missing'
  /** The render includes no files, and leaves the directive in the text. */
  | 'text'
  /** The host cannot tell. Nothing is put in its place, and what stands below it is not certain. */
  | 'unavailable';

/**
 * Finds the file an include directive names.
 *
 * @param target - The target, with its attribute references replaced.
 * @param from - The file the directive stands in.
 * @returns The file and its text, or why there is none.
 */
export type IncludeResolver = (target: string, from: string) => IncludeAnswer;

/** A joint or a comment in a list, which is text where what comes below makes it so. */
const MAY_BE_TEXT = /^(?:\+$|\/\/\/)/;

/** What the files of one document have in common. */
export interface PreprocessorContext {
  /** As they are at the line that is read. */
  readonly attributes: DocumentAttributes;
  /** Learns of directives and skipped regions. */
  readonly recorder: StructureRecorder;
  /** Finds the text of an include. */
  readonly resolveInclude: IncludeResolver;
  /** The conditions to answer the other way round. */
  readonly answers: ConditionAnswers;
  /** How much was included so far, which is limited: a file that includes itself twice would never end. */
  readonly spent: { includes: number; characters: number; copiedCells: number; copiedLines: number };
}

/** A file, or a part of one, that is being read. */
interface OpenFile {
  readonly lines: SourceLine[];
  at: number;
  /** Whether its directives count. */
  isRead: boolean;
  /** How many files may be open for another to be included. */
  readonly maxDepth: number;
}

/** A region that is open, and whether its lines are left out. */
interface OpenRegion {
  readonly target: string;
  readonly isSkipped: boolean;
  /** The files the outermost region that leaves lines out has left out some of so far. */
  readonly leftOut: Set<string>;
}

/**
 * Hands out the lines of a document as its render reads them: with the lines of included files in the place of their
 * directives and without those of regions whose condition is not met (`PreprocessorReader` of Asciidoctor). A directive
 * is decided when its line is reached, with the attributes set by then.
 */
export class Preprocessor implements LineSource {
  private files: OpenFile[];
  private regions: OpenRegion[] = [];
  private isWritten = false;
  /** The line handed out last. */
  private last: SourceLine | null = null;
  /** The escaped directive that was handed out last, without its backslash and with it. */
  private escaped: { readonly read: SourceLine; readonly written: SourceLine } | null = null;
  /** How many files may be open at most, which the host can limit with `max-include-depth`. */
  private readonly deepest: number;

  /**
   * Starts at the first line.
   *
   * @param lines - Those of the file itself.
   * @param context - What it shares with the files it includes.
   */
  constructor(lines: readonly SourceLine[], private readonly context: PreprocessorContext) {
    this.deepest = Math.min(MAX_INCLUDE_DEPTH, Math.max(0, Number.parseInt(context.attributes.get('max-include-depth') ?? '', 10) || 0));
    this.files = [{ lines: [...lines], at: 0, isRead: true, maxDepth: this.deepest }];
  }

  /** @inheritdoc */
  next(): SourceLine | undefined {
    for (let file = this.files.at(-1); file !== undefined; file = this.files.at(-1)) {
      const line = file.lines[file.at];
      if (line === undefined) {
        if (this.files.length === 1) return undefined;
        this.files.pop();
        continue;
      }
      file.at++;
      const read = file.isRead ? this.process(line, file) : line;
      if (read === null) continue;
      this.last = read;
      return read;
    }
    return undefined;
  }

  /** @inheritdoc */
  peekAsWritten(): SourceLine | undefined {
    const file = this.files.at(-1);
    return file?.lines[file.at];
  }

  /** @inheritdoc */
  readAsWritten(isOn: boolean): void {
    const file = this.files.at(-1);
    if (file === undefined || (isOn ? !file.isRead : !this.isWritten)) return;
    // Where an included file ends in between, the directives of the one around it count again, as in Asciidoctor.
    file.isRead = !isOn;
    this.isWritten = isOn;
  }

  /** @inheritdoc */
  takeBack(line: SourceLine): void {
    const file = this.files.at(-1);
    if (file !== undefined) file.lines[--file.at] = line;
  }

  /**
   * Remembers the place, to read on from it again.
   *
   * @returns What goes back to it.
   */
  save(): () => void {
    const files = this.files.map((file) => ({ ...file, lines: [...file.lines] }));
    const regions = [...this.regions];
    const { last } = this;
    return () => {
      this.last = last;
      this.files = files;
      this.regions = regions;
    };
  }

  /** @inheritdoc */
  withEscape(line: SourceLine): SourceLine | null {
    return this.escaped?.read === line ? this.escaped.written : null;
  }

  private get isSkipping(): boolean {
    return this.regions.at(-1)?.isSkipped ?? false;
  }

  /** What a line of an AsciiDoc file is after its directives: a line to read, or null where nothing is left of it. */
  private process(line: SourceLine, file: OpenFile): SourceLine | null {
    const directive = directiveOf(line.text);
    if (directive !== null && directive.name !== 'include') {
      if (directive.isEscaped) return this.unescape(line);
      this.enterOrLeave(directive, line, file);
      return null;
    }
    const region = this.regions.at(-1);
    if (region?.isSkipped) {
      this.context.recorder.mark(line, 'skipped');
      if (line.file !== null) region.leftOut.add(line.file);
      return null;
    }
    if (directive === null) return line;
    return directive.isEscaped ? this.unescape(line) : this.include(directive, line);
  }

  private unescape(line: SourceLine): SourceLine {
    const read = partOf(line, 1);
    this.escaped = { read, written: line };
    return read;
  }

  private enterOrLeave(directive: Directive, line: SourceLine, file: OpenFile): void {
    const { recorder, attributes, answers } = this.context;
    if (directive.name === 'endif') {
      const target = directive.target.toLowerCase();
      if (directive.text === '' && (target === '' || target === this.regions.at(-1)?.target)) this.regions.pop();
      recorder.mark(line, this.isSkipping ? 'skipped' : 'directive');
      return;
    }
    const isSkipping = this.isSkipping;
    recorder.mark(line, isSkipping ? 'skipped' : 'directive');
    if (isSkipping && line.file !== null) this.regions.at(-1)?.leftOut.add(line.file);
    if (!isWellFormed(directive)) return;
    const hasText = directive.name !== 'ifeval' && directive.text !== '';
    let isSkipped = isSkipping;
    const leftOut = (isSkipping ? this.regions.at(-1)?.leftOut : undefined) ?? new Set<string>();
    if (!isSkipping) {
      const { isMet, opposite } = decideCondition(directive, attributes, answers);
      isSkipped = !isMet;
      const place = placeOf(line);
      if (isSkipped && place !== null) recorder.addSkippedRegion({ place, needs: opposite, files: leftOut });
    }
    if (!hasText) this.regions.push({ target: directive.name === 'ifeval' ? '' : directive.target.toLowerCase(), isSkipped, leftOut });
    else if (isSkipped) {
      recorder.mark(line, 'skipped');
      if (line.file !== null) leftOut.add(line.file);
    } else {
      // The text of a condition that is met is a line like any other, which may be a directive itself.
      file.lines[--file.at] = partOf(line, directive.start, directive.start + directive.text.trimEnd().length);
    }
  }

  /** Opens the file an include names, or says in the text that there is none. */
  private include(directive: Directive, line: SourceLine): SourceLine | null {
    const { attributes, recorder, spent } = this.context;
    const policy = attributes.get('attribute-missing');
    const target = attributes.substitute(directive.target, policy === 'warn' ? 'drop-line' : undefined);
    const maxDepth = this.files.at(-1)?.maxDepth ?? this.deepest;
    recorder.mark(line, 'include');
    if (target !== null && target !== '' && this.files.length > maxDepth) return this.found(line, target, 'text', line);
    const isAffordable = spent.includes < MAX_INCLUDE_EXPANSIONS && spent.characters < MAX_INCLUDED_CHARACTERS;
    let answer: IncludeAnswer = 'missing';
    if (target !== null && target !== '') answer = isAffordable ? this.context.resolveInclude(withCharacters(target), line.file ?? '') : 'unavailable';
    if (answer === 'unavailable') return this.found(line, target ?? '', 'unavailable', null);
    // What the render writes in the place of the directive has the target with its references replaced.
    const written = (text: string): SourceLine => ({ text, file: line.file, number: line.number, from: line.from, span: line.text.length });
    if (answer === 'text') {
      const list = attributes.has('compat-mode') ? directive.text : `role=include${directive.text === '' ? '' : `,${directive.text}`}`;
      return this.found(line, target ?? '', 'text', written(`link:${target?.includes(' ') ? `pass:c[${target}]` : target}[${list}]`));
    }
    const listed = readAttributeList(attributes.substitute(directive.text) ?? '');
    if (answer === 'missing') {
      const isDropped = listed.has('optional-option') || (policy === 'drop-line' && !target);
      return this.found(line, target ?? '', 'missing', isDropped ? null : { ...written(`Unresolved directive in ${line.file} - include::${target || directive.target}[${directive.text}]`), file: null });
    }
    spent.includes++;
    spent.characters += answer.content.length;
    recorder.open(answer.file, linesOf(answer.content, answer.file));
    this.open({ ...answer, isAsciiDoc: holdsDirectives(target ?? '') }, listed, maxDepth, line);
    return this.found(line, target ?? '', 'read', null, answer.file);
  }

  private open(answer: { readonly file: string; readonly content: string; readonly isAsciiDoc: boolean }, listed: ListedAttributes, maxDepth: number, line: SourceLine): void {
    const lines = [...includedLines(answer.content, answer.file, answer.isAsciiDoc, listed)];
    for (const { added = 0 } of lines) this.context.spent.characters += added;
    const depth = listed.get('depth');
    // What is no number leads no deeper, as 0 does.
    const deepest = depth === undefined ? maxDepth : Math.min(this.deepest, this.files.length + Math.max(0, Number.parseInt(depth.text ?? '', 10) || 0));
    const offset = listed.get('leveloffset');
    if (lines.length > 0 && offset !== undefined) {
      const current = this.context.attributes.get('leveloffset');
      const own = (text: string): SourceLine => ({ text, file: null, number: line.number, from: 0 });
      lines.unshift(own(`:leveloffset: ${offset.text ?? ''}`), own(''));
      lines.push(own(''), own(current ? `:leveloffset: ${current}` : ':leveloffset!:'));
    }
    if (lines.length === 0) return;
    this.files.push({ lines, at: 0, isRead: answer.isAsciiDoc, maxDepth: deepest });
  }

  private found(line: SourceLine, target: string, outcome: IncludeEvent['outcome'], rest: SourceLine | null, file: string | null = null): SourceLine | null {
    const place = placeOf(line);
    if (outcome === 'unavailable' && this.last !== null && MAY_BE_TEXT.test(this.last.text)) this.context.recorder.addDoubtful([this.last]);
    if (place !== null) this.context.recorder.add({ type: 'include', target, file, place, outcome, above: this.last !== null && canBeUnderlined(this.last.text) ? placeOf(this.last) : null });
    return rest;
  }
}
