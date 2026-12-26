/** What `run.mjs` builds once against the working tree and once against an older revision. */

import { HAS_BLOCK_READER, readWithBlockReader, readWithScanners, type Reading } from './measures';
import type { ComparisonDocument } from './documents';

export { makeDocument } from './documents';
export { editedText } from './edited-text';
export { SHORT_RUNS } from './short-runs';
export { differences, MEASURES, readWithScanners } from './measures';

/** The readers the long run compares with Asciidoctor, as far as the revision has them. */
export const READERS: Readonly<Record<string, (document: ComparisonDocument) => Reading>> = { scanners: readWithScanners, ...(HAS_BLOCK_READER && { reader: readWithBlockReader }) };
