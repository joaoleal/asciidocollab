/**
 * Tells what Asciidoctor does while it reads a document and keeps to itself: the lines its conditions leave out, the
 * include directives it follows and the attribute entries it stores. Its source has no place to ask for any of them, so
 * calls are put into it as it is loaded. Import this module first, and then load `asciidoctor` with `await import()`.
 *
 * One mistake is set right as well: Asciidoctor counts the lines below a condition with its text on the same line, such as
 * `ifdef::x[text]`, one too high.
 */

import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { fileURLToPath } from 'node:url';

/** What was seen since the last `clear()`. */
export const seen = {
  /** `PATH:LINE` of every line a condition left out. */
  skipped: [],
  /** The include directives, each with where it stands and the file that was read, or null. */
  includes: [],
  /** The attribute entries as `NAME=VALUE`, or the bare name with its `!` for one that unsets the attribute. */
  entries: [],
  clear() {
    this.skipped = [];
    this.includes = [];
    this.entries = [];
  },
};

globalThis.asciidoctorWatch = {
  skips(reader) {
    seen.skipped.push(`${reader.path}:${reader.lineno}`);
  },
  includes(reader, target) {
    seen.includes.push({ path: reader.path, line: reader.lineno, target, file: null });
  },
  async reads(text, path) {
    const content = await text;
    seen.includes.at(-1).file = path;
    return content;
  },
  stores(name, value) {
    const bare = name.replaceAll(/[^\p{Alphabetic}\p{N}\p{Pc}-]/gu, '').toLowerCase();
    seen.entries.push(/^!|!$/.test(name) ? `${bare}!` : `${bare}=${value}`);
  },
};

/** The calls for each file: the text they are put behind or in front of, how often it stands there, and what it becomes. */
const CALLS = {
  'reader.js': [
    [/if \(this\.#skipping\) \{\n(?=\s+super\._shift\(\))/g, 3, (text) => `${text}globalThis.asciidoctorWatch.skips(this)\n`],
    [/if \(await this\.#preprocessIncludeDirective\(target, /g, 1, (text) => `globalThis.asciidoctorWatch.includes(this, target)\n${text}`],
    [/_fsp\.readFile\(incPath, 'utf8'\)/g, 3, (text) => `globalThis.asciidoctorWatch.reads(${text}, relpath)`],
    [/ {8}this\._lines\.push\(''\)\n/g, 1, (text) => `${text}this.lineno--\n`],
  ],
  'parser.js': [[/ {4}\/\/ Pre-process pass macros with full async subs/g, 1, (text) => `globalThis.asciidoctorWatch.stores(match[1], value)\n${text}`]],
};

/** The source with the calls in it. Another version of Asciidoctor may need them elsewhere, which must not go unnoticed. */
function withCalls(source, file) {
  return CALLS[file].reduce((text, [pattern, count, call]) => {
    const found = text.match(pattern)?.length ?? 0;
    if (found !== count) throw new Error(`Asciidoctor's ${file} has ${found} places for ${pattern}, not ${count}: look for the new ones.`);
    return text.replaceAll(pattern, call);
  }, source);
}

registerHooks({
  load(url, context, nextLoad) {
    const file = /\/@asciidoctor\/core\/src\/(\w+\.js)$/.exec(url)?.[1];
    if (file === undefined || !(file in CALLS)) return nextLoad(url, context);
    return { format: 'module', shortCircuit: true, source: withCalls(readFileSync(fileURLToPath(url), 'utf8'), file) };
  },
});
