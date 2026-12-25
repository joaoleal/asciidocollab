'use strict';

/**
 * Turns a converted page title into text for the tab title and the link preview: its markup removed,
 * its entities (`&#8217;`) kept for the browser to read, and a straight quote written as `&quot;` so
 * the value stays inside an attribute. Output with a triple-stash, since it is already escaped.
 *
 * @param html - The title as Antora converted it.
 * @returns The title without tags, safe in text and in a quoted attribute.
 */
module.exports = (html) => (typeof html === 'string' ? withoutTags(html).replaceAll('"', '&quot;') : '');

/** Cuts at every `<`, so none can remain, not even one of a broken tag. */
function withoutTags(html) {
  const [start, ...rest] = html.split('<');
  return start + rest.map((piece) => piece.slice(piece.indexOf('>') + 1)).join('');
}
