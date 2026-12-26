import type { DocumentKind } from './documents';

/** The documents every run of the test suite compares. */
export const SHORT_RUNS: ReadonlyArray<{ readonly kind: DocumentKind; readonly seed: number; readonly count: number }> = [
  { kind: 'plain', seed: 1, count: 600 },
  { kind: 'regions', seed: 2, count: 600 },
  { kind: 'includes', seed: 3, count: 600 },
  { kind: 'books', seed: 4, count: 600 },
  { kind: 'rare', seed: 5, count: 600 },
  { kind: 'chapters', seed: 6, count: 600 },
];
