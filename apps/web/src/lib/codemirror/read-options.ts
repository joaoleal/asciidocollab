import type { ReadOptions } from '@asciidocollab/asciidoc-core';
import type { ProjectSymbolIndex } from './asciidoc-symbol-index';

/** What no entry of a document changes in the preview. */
const LOCKED: ReadonlySet<string> = new Set(['showtitle']);

/**
 * What the block reader needs to read a file of the project as the HTML preview shows it: the attributes and the level
 * offset in effect at its top, and the files it includes.
 *
 * @param index - The project as it is indexed.
 * @param fileId - The file to read.
 * @returns The options for `readStructure` and `readEveryRegion`.
 */
export function readOptionsFor(index: ProjectSymbolIndex, fileId: string): ReadOptions {
  const offset = index.inheritedOffset(fileId);
  return {
    file: fileId,
    // The preview renders each file as a document of its own, with what is in effect where the main file includes it. It puts
    // no page around it and shows its title, whatever the project or the document says.
    attributes: new Map([
      ...index.regionStart(fileId),
      ...(offset === 0 ? [] : [['leveloffset', String(offset)] as const]),
      ['embedded', ''],
      ['showtitle', ''],
    ]),
    locked: LOCKED,
    unset: index.unsetAbove(fileId),
    resolveInclude: (target, from, open) => {
      const file = index.resolveInclude(from, target);
      // The preview includes no file within itself.
      if (file === null || open.has(file)) return 'missing';
      const content = index.getContent(file);
      return content === null ? 'unavailable' : { file, content };
    },
  };
}
