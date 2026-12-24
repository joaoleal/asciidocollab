import type { FastifyInstance } from 'fastify';

const QUOTE = 34;
const BACKSLASH = 92;
const COMMA = 44;
const OPEN_BRACKET = 91;
const OPEN_BRACE = 123;

/**
 * Finds where a JSON string ends.
 *
 * @param text - The JSON text.
 * @param start - The position of the opening quote.
 * @returns The position of the closing quote, or the end of a text that has none.
 */
function endOfString(text: string, start: number): number {
  for (let end = text.indexOf('"', start + 1); end !== -1; end = text.indexOf('"', end + 1)) {
    let escapes = 0;
    while (text.codePointAt(end - 1 - escapes) === BACKSLASH) escapes += 1;
    if (escapes % 2 === 0) return end;
  }
  return text.length;
}

/**
 * Tells whether JSON text may parse into more than a number of values. Every value but the first needs a comma or an
 * opening bracket outside strings, so those are counted, with one for the first, and nothing is built to find out. A
 * container in a list counts for two: one it is, and one it could hold.
 *
 * @param text - The JSON text, valid or not.
 * @param most - The most values allowed.
 * @returns True once there are more.
 */
export function mayHoldMoreValuesThan(text: string, most: number): boolean {
  let marks = 1;
  for (let index = 0; index < text.length; index += 1) {
    const code = text.codePointAt(index);
    if (code === QUOTE) index = endOfString(text, index);
    else if (code === COMMA || code === OPEN_BRACKET || code === OPEN_BRACE) {
      marks += 1;
      if (marks > most) return true;
    }
  }
  return false;
}

/**
 * Has a scope refuse JSON of too many values with 413 before it is parsed. A body limit alone does not bound memory: a
 * list of empty objects takes some thirty times its size once parsed, while a long text takes little more than its own.
 *
 * @param scope - The encapsulated scope whose routes read JSON.
 * @param most - The most values one body may hold.
 */
export function installBoundedJsonParser(scope: FastifyInstance, most: number): void {
  const parse = scope.getDefaultJsonParser('error', 'error');
  scope.addContentTypeParser('application/json', { parseAs: 'string' }, (request, body, done) => {
    const text = typeof body === 'string' ? body : body.toString('utf8');
    if (mayHoldMoreValuesThan(text, most)) {
      done(Object.assign(new Error('The body holds too many values'), { statusCode: 413 }), undefined);
      return;
    }
    // The return value is for parsers that answer with a promise; this one calls `done`.
    void parse(request, text, done);
  });
}
