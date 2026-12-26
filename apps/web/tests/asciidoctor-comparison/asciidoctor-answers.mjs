/**
 * What the installed Asciidoctor makes of a document, measured as `measures.ts` measures our own readers. It is an ES
 * module of its own because Asciidoctor is one, and the Jest of this package runs CommonJS: `short-run.test.ts` starts it as
 * a process, and `run.mjs` imports it.
 *
 * As a process it reads `{ documents }` as JSON from its input and writes the answers as JSON to its output.
 */

import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { text as readAll } from 'node:stream/consumers';
import { pathToFileURL } from 'node:url';
import { seen } from './asciidoctor-watch.mjs';

const { Document, load, LoggerManager, MemoryLogger, Reader } = await import('asciidoctor');

const messages = new MemoryLogger();
LoggerManager.logger = messages;
/**
 * The blocks a warning on the console names as never closed. The reader Asciidoctor gives the lines of a list item
 * knows no logger; most of what it warns of is logged as well, when the lines are taken for the item.
 */
const unclosedOnConsole = [];
const UNCLOSED = /unterminated (\w+) block$/;
console.warn = (message) => {
  unclosedOnConsole.push(...(UNCLOSED.exec(String(message?.text ?? message))?.slice(1) ?? []));
};

/**
 * Asciidoctor.js shows nothing of an AsciiDoc cell in a description list: it walks the blocks of a document to render
 * such cells and does not know that this list keeps its items in pairs. Asciidoctor itself, which makes the PDF, shows
 * them. The answers are those without this fault, so that it stands in the way of no other difference.
 */
const renderCells = Document.prototype._convertAsciiDocCells;
Document.prototype._convertAsciiDocCells = function renderAllCells(block = this) {
  return renderCells.call(this, block.blocks?.some((child) => Array.isArray(child)) ? { blocks: block.blocks.flat(2).filter(Boolean) } : block);
};

/** The closing line Asciidoctor last looked for, which is the fence of the block it then calls never closed. */
let fence = '';
const readLinesUntil = Reader.prototype.readLinesUntil;
Reader.prototype.readLinesUntil = function noteFence(...args) {
  fence = args[0]?.terminator ?? '';
  return readLinesUntil.apply(this, args);
};
messages.add = function addWithFence(...args) {
  const isAdded = MemoryLogger.prototype.add.apply(this, args);
  this.messages.at(-1).fence = fence;
  return isAdded;
};

/**
 * Whether the main file holds a fence. Asciidoctor looks ahead over an include line, and then places a block of the
 * main file in the included one, or the other way around; so the text of the fence tells it, unless both files have it.
 */
function isInMain(fence, document) {
  const has = (text) => text.includes(fence);
  if (!has(document.text)) return 'no';
  return Object.values(document.files).some((content) => has(content)) ? 'maybe' : 'yes';
}

/** Titles of included files, whose headings are not measured: the readers of one file do not see them. */
const INCLUDED_TITLE = /^Child/;

/**
 * Whether Asciidoctor stopped at the one line of these documents it cannot read, an author line without a name: nothing
 * but blanks it does not count as such, like a non-breaking space, or but underscores, which it takes for blanks. The
 * second kind stops it only at an AsciiDoc cell, which gets the author of the document around it.
 */
const isNamelessAuthor = (error) => /reading 'includes'[^]*?\bapplyHeaderSubs\b[^]*?\bparseHeaderMetadata\b|reading 'replace'[^]*?\bprocessAuthors\b[^]*?\bCell\.create\b/.test((error.cause ?? error).stack);

/**
 * A title that belongs to no section with an escaped directive right below. Asciidoctor.js loses the backslash too early
 * there, and with it the level of the title or all of its text.
 */
const ESCAPE_BELOW_DISCRETE_TITLE = /^\[(?:discrete|float)[^\]\r\n]*\][ \t]*(?:\r\n?|\n)[^\r\n]*(?:\r\n?|\n)\\(?:include|ifn?def|ifeval|endif)::/m;

/** The documents of the AsciiDoc cells read so far. Those of a row that is not complete are in no table. */
let cellDocuments = [];
const createDocument = Document.create;
Document.create = async function noteCell(...args) {
  const document = await createDocument.apply(this, args);
  if (document.parentDocument) cellDocuments.push(document);
  return document;
};

/**
 * A level offset without a number. Asciidoctor.js counts on with the "not a number" it reads and never comes to the
 * end of a document with a section below it, so such a document has no answer.
 */
const ENDLESS_LEVEL_OFFSET = /(?::leveloffset:[ \t]+|\bleveloffset=)(?![+-]?[ \t]*\d)\S/;

const sorted = (names) => [...new Set(names)].sort();

/** Every block below a block, those of lists, tables' AsciiDoc cells left out as they are documents of their own. */
function* blocksBelow(block) {
  for (const child of (block.getBlocks?.() ?? []).flat(3)) {
    if (!child) continue;
    yield child;
    yield* blocksBelow(child);
  }
}

/** The ids of the blocks in a document, with those in its tables. */
function* idsIn(document) {
  if (document.id) yield document.id;
  for (const block of blocksBelow(document)) {
    if (block.id) yield block.id;
    for (const row of block.getContext() === 'table' ? [...block.rows.head, ...block.rows.body, ...block.rows.foot] : []) {
      for (const cell of row) if (cell.innerDocument) yield* idsIn(cell.innerDocument);
    }
  }
}

/** The words of a document that stand for themselves, which `documents.ts` makes unlike each other. */
const WORD = /[A-Za-z]q\d+/g;

/**
 * The kinds of blocks the words of a document end up in, by word. A word can be in several: the render reads a cell that
 * is repeated as often.
 */
class WordContexts {
  constructor() {
    this.contexts = {};
    this.nestedTitles = [];
  }

  note(text, context) {
    if (typeof text !== 'string') return;
    for (const [word] of text.matchAll(WORD)) if (!(this.contexts[word] ??= []).includes(context)) this.contexts[word].push(context);
  }

  readDocument(document, isNested = false) {
    this.note(document.header?.rawTitle, 'title');
    for (const block of document.blocks) this.read(block, isNested);
  }

  read(block, isNested) {
    const { context } = block;
    const isTitle = context === 'section' || context === 'floating_title';
    if (isTitle && isNested) this.nestedTitles.push(`${block.level} ${block.rawTitle}`);
    if (context !== 'preamble') this.note(block.rawTitle, isTitle ? 'title' : 'block-title');
    for (const name of ['attribution', 'citetitle']) this.note(block.attributes?.[name], 'credit');
    if (context === 'table') return this.readTable(block);
    if (context === 'dlist') {
      for (const [terms, item] of block.blocks) {
        for (const term of terms) this.note(term._text, 'term');
        if (item) this.readItem(item, isNested);
      }
      return;
    }
    if (context === 'list_item') return this.readItem(block, isNested);
    this.note(block.lines?.join('\n'), context);
    for (const child of block.blocks ?? []) this.read(child, isNested);
  }

  readItem(item, isNested) {
    this.note(item._text, 'item');
    for (const child of item.blocks) this.read(child, isNested);
  }

  readTable(table) {
    for (const cell of [...table.rows.head, ...table.rows.body, ...table.rows.foot].flat()) {
      if (!cell.innerDocument) this.note(cell._text, 'cell');
    }
  }
}

/** Keeps the files of the last document that had some, as all documents of a run include the same ones. */
class IncludeFolder {
  constructor() {
    this.folder = mkdtempSync(path.join(tmpdir(), 'asciidoctor-comparison-'));
    this.written = '';
  }

  hold(files) {
    const wanted = JSON.stringify(files);
    if (wanted === this.written || Object.keys(files).length === 0) return;
    rmSync(this.folder, { recursive: true, force: true });
    mkdirSync(this.folder);
    for (const [name, content] of Object.entries(files)) writeFileSync(path.join(this.folder, name), content);
    this.written = wanted;
  }

  remove() {
    rmSync(this.folder, { recursive: true, force: true });
  }
}

/**
 * The entries the last paragraph shows, each a name and its value. Null where it is no paragraph the render fills in: in
 * the cell of a table, or as the text of a list item, whose references are replaced before a `{set:}` in the text above
 * counts.
 */
function shownEntries(html) {
  const at = html.indexOf('QQ');
  const isInTable = [...html.slice(0, Math.max(0, at)).matchAll(/<(\/)?table/g)].reduce((depth, [, close]) => depth + (close ? -1 : 1), 0) > 0;
  const isItemText = /<(?:dd|li|td)>\s*<p>(?:(?!<\/p>)[^])*$/.test(html.slice(Math.max(0, at - 5000), Math.max(0, at)));
  const shown = /QQ((?:(?!QQ)[^])*)QQ/.exec(html)?.[1];
  // Nor is it one of its own below a line that is still text: a `{set:}` in that can count later than the references.
  const isBelowText = !/(?:>|^)\s*$/.test(html.slice(Math.max(0, at - 200), Math.max(0, at)));
  if (isInTable || isItemText || isBelowText || shown === undefined || shown.includes('{sp}')) return null;
  // A reference to an attribute that is not set stays as it is.
  return [...shown.matchAll(/(k\w+)=((?:(?! k\w+=).)*)/gs)].map(([, name, value]) => [name, value.trimEnd()]).filter(([name, value]) => value !== `{${name}}`);
}

/**
 * Reads one document with Asciidoctor.
 *
 * @param document - The text, the attributes set from outside and the files it can include.
 * @param folder - Where to put those files.
 * @returns The measures, or why Asciidoctor has no answer.
 */
export async function answer(document, folder) {
  if ([document.text, ...Object.values(document.files)].some((text) => ENDLESS_LEVEL_OFFSET.test(text))) return { crash: 'a level offset without a number' };
  if ([document.text, ...Object.values(document.files)].some((text) => ESCAPE_BELOW_DISCRETE_TITLE.test(text))) return { crash: 'an escaped directive below a title of no section' };
  cellDocuments = [];
  messages.clear();
  seen.clear();
  unclosedOnConsole.length = 0;
  folder.hold(document.files);
  let html;
  let parsed;
  try {
    parsed = await load(document.text, {
      // Without files of its own a document keeps its include lines as text, as a reader of one file alone does.
      safe: Object.keys(document.files).length > 0 ? 'safe' : 'secure',
      base_dir: folder.folder,
      // The app shows the title of a document, whatever that says.
      attributes: { ...document.attributes, showtitle: '' },
    });
    html = await parsed.convert();
  } catch (error) {
    if (isNamelessAuthor(error)) return { crash: String(error) };
    throw error;
  }
  // By kind and not by line: inside a list item Asciidoctor names the wrong line.
  const unclosed = messages
    .getMessages()
    .flatMap((message) => {
      const kind = UNCLOSED.exec(message.text)?.[1];
      return kind === undefined ? [] : [{ kind, inMain: isInMain(message.fence, document) }];
    });
  const words = new WordContexts();
  words.readDocument(parsed);
  for (const cell of cellDocuments) words.readDocument(cell, true);
  const headings = [];
  const parts = parsed.header?.rawTitle ? [parsed.header.rawTitle] : [];
  const discrete = [];
  for (const block of blocksBelow(parsed)) {
    const context = block.getContext();
    if (context === 'section' && block.level === 0) parts.push(block.rawTitle);
    if (context === 'section' && block.level > 0) headings.push(`${block.level} ${block.rawTitle}`);
    if (context === 'floating_title') discrete.push(`${block.level} ${block.rawTitle}`);
  }
  const entries = shownEntries(html);
  const ownTitle = (title) => !INCLUDED_TITLE.test(title.replace(/^\d /, ''));
  return {
    headings: headings.filter(ownTitle),
    parts: parts.filter(ownTitle),
    discrete: discrete.filter(ownTitle),
    anchors: sorted([...idsIn(parsed), ...[...html.matchAll(/<[a-z][^<>]* id="([^"]+)"/g)].map((match) => match[1])].filter((id) => /^a[\dZ]+$/.test(id))),
    references: sorted([...html.matchAll(/href="#(r[\dZ]+)"/g)].map((match) => match[1])),
    entries: entries && sorted(entries.map(([name]) => name)),
    values: entries && sorted(entries.map(([name, value]) => `${name}=${value}`)),
    unclosed: unclosed.filter((block) => block.inMain !== 'no').map((block) => (block.inMain === 'maybe' ? `${block.kind}?` : block.kind)),
    unclosedInAnyFile: unclosed.map((block) => block.kind),
    unclosedOnConsole: [...unclosedOnConsole],
    nested: sorted(words.nestedTitles),
    words: words.contexts,
    skipped: skippedLines(document.text),
    includes: seen.includes.map(({ path: from, line, target, file }) => ({ from: from === '<stdin>' ? null : from, line: isInPart(from, document) ? null : line, target, file })),
    stored: storedEntries(document),
  };
}

/**
 * The attribute entries, without those of level offsets, some of which Asciidoctor makes up. Null for a man page: when its
 * first section is not as it should be, the entries above it are read once more.
 */
function storedEntries({ text, files }) {
  if ([text, ...Object.values(files)].some((content) => content.includes(':doctype: manpage'))) return null;
  return seen.entries.filter((entry) => !/^leveloffset[=!]/.test(entry));
}

/** Whether a document includes some lines of a file only, whose numbers Asciidoctor counts as if they stood together. */
const isInPart = (file, { text, files }) => [text, ...Object.values(files)].some((content) => content.includes(`include::${file}[`) && content.split(`include::${file}[`).slice(1).some((behind) => /^[^\n]*(?:lines|tags?)=/.test(behind)));

/** The numbers of the lines of the main file that conditions left out, without those of directives. */
function skippedLines(text) {
  const lines = text.split(/\r\n|\n|\r/);
  const numbers = seen.skipped.flatMap((line) => (line.startsWith('<stdin>:') ? [Number(line.slice(8))] : []));
  return [...new Set(numbers)].filter((number) => !/^\u{FEFF}?(?:ifn?def|ifeval|endif)::.*\]\s*$/u.test(lines[number - 1] ?? '')).toSorted((one, other) => one - other);
}

/** Answers many documents, one after the other. */
async function answers(documents) {
  const folder = new IncludeFolder();
  try {
    const all = [];
    for (const document of documents) all.push(await answer(document, folder));
    return all;
  } finally {
    folder.remove();
  }
}

export { IncludeFolder };

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const { documents } = JSON.parse(await readAll(process.stdin));
  process.stdout.write(JSON.stringify(await answers(documents)));
}
