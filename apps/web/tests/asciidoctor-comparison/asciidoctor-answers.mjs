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
import { Document, load, LoggerManager, MemoryLogger } from 'asciidoctor';

const messages = new MemoryLogger();
LoggerManager.logger = messages;
// Asciidoctor reads the lines of a list item twice, and the first time with a reader that knows no logger: what that
// one warns of on the console is said again when the item is parsed.
console.warn = () => {};

/**
 * Asciidoctor.js shows nothing of an AsciiDoc cell in a description list: it walks the blocks of a document to render
 * such cells and does not know that this list keeps its items in pairs. Asciidoctor itself, which makes the PDF, shows
 * them. The answers are those without this fault, so that it stands in the way of no other difference.
 */
const renderCells = Document.prototype._convertAsciiDocCells;
Document.prototype._convertAsciiDocCells = function renderAllCells(block = this) {
  return renderCells.call(this, block.blocks?.some((child) => Array.isArray(child)) ? { blocks: block.blocks.flat(2).filter(Boolean) } : block);
};

/** Titles of included files, whose headings are not measured: the readers of one file do not see them. */
const INCLUDED_TITLE = /^Child/;

/** The message of the one crash of Asciidoctor the documents run into: an author line in an AsciiDoc table cell. */
const KNOWN_CRASH = /Cannot read properties of undefined/;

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

/** The entries the last paragraph shows, or null where it is no paragraph the render fills in. */
function shownEntries(html) {
  if (/<table(?:(?!<\/table>)[^])*QQ/.test(html)) return null;
  const shown = /QQ((?:(?!QQ)[^])*)QQ/.exec(html)?.[1];
  if (shown === undefined || shown.includes('{sp}')) return null;
  return sorted([...shown.matchAll(/(k\w+)=v/g)].map((match) => match[1]));
}

/**
 * Reads one document with Asciidoctor.
 *
 * @param document - The text, the attributes set from outside and the files it can include.
 * @param folder - Where to put those files.
 * @returns The measures, or why Asciidoctor has no answer.
 */
export async function answer(document, folder) {
  if (ENDLESS_LEVEL_OFFSET.test(document.text)) return { crash: 'a level offset without a number' };
  messages.clear();
  folder.hold(document.files);
  let html;
  let parsed;
  try {
    parsed = await load(document.text, {
      // Without files of its own a document keeps its include lines as text, as a reader of one file alone does.
      safe: Object.keys(document.files).length > 0 ? 'safe' : 'secure',
      base_dir: folder.folder,
      attributes: { ...document.attributes },
    });
    html = await parsed.convert();
  } catch (error) {
    if (KNOWN_CRASH.test(String(error))) return { crash: String(error) };
    throw error;
  }
  // By kind and not by line: inside a list item Asciidoctor names the wrong line.
  const unclosed = messages
    .getMessages()
    .filter((message) => message.sourceLocation?.path === '<stdin>')
    .flatMap((message) => /^unterminated (\w+) block$/.exec(message.text)?.[1] ?? []);
  const headings = [];
  const parts = parsed.header?.rawTitle ? [parsed.header.rawTitle] : [];
  const discrete = [];
  const blockIds = [];
  for (const block of blocksBelow(parsed)) {
    const context = block.getContext();
    if (block.id) blockIds.push(block.id);
    if (context === 'section' && block.level === 0) parts.push(block.rawTitle);
    if (context === 'section' && block.level > 0) headings.push(`${block.level} ${block.rawTitle}`);
    if (context === 'floating_title') discrete.push(block.rawTitle);
  }
  const ownTitle = (title) => !INCLUDED_TITLE.test(title.replace(/^\d /, ''));
  return {
    headings: headings.filter(ownTitle),
    parts: parts.filter(ownTitle),
    discrete: discrete.filter(ownTitle),
    anchors: sorted([...blockIds, ...[...html.matchAll(/id="([^"]+)"/g)].map((match) => match[1])].filter((id) => /^a[\dZ]+$/.test(id))),
    references: sorted([...html.matchAll(/href="#(r[\dZ]+)"/g)].map((match) => match[1])),
    entries: shownEntries(html),
    unclosed,
  };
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
