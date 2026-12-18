import { compareFileNames, compareFilePaths } from '@/lib/file-name-order';

describe('compareFileNames', () => {
  test('orders numbers inside names by value, not character by character', () => {
    const names = ['page-1000.adoc', 'page-10.adoc', 'page-2.adoc', 'page-100.adoc', 'page-1.adoc'];

    expect(names.toSorted(compareFileNames)).toEqual([
      'page-1.adoc',
      'page-2.adoc',
      'page-10.adoc',
      'page-100.adoc',
      'page-1000.adoc',
    ]);
  });

  test('ignores letter case, and still gives names that differ only in case a fixed order', () => {
    expect(['beta', 'Alpha', 'alpha', 'Beta'].toSorted(compareFileNames)).toEqual(['Alpha', 'alpha', 'Beta', 'beta']);
    expect(compareFileNames('README', 'Readme')).not.toBe(0);
    expect(compareFileNames('same', 'same')).toBe(0);
  });
});

describe('compareFilePaths', () => {
  test('orders paths folder by folder, numbers by value', () => {
    const paths = ['docs/page-10.adoc', 'docs/page-2.adoc', 'chapter-10/a.adoc', 'chapter-9/a.adoc', 'docs/page-1/'];

    expect(paths.toSorted(compareFilePaths)).toEqual([
      'chapter-9/a.adoc',
      'chapter-10/a.adoc',
      'docs/page-1/',
      'docs/page-2.adoc',
      'docs/page-10.adoc',
    ]);
  });

  test('keeps a folder’s files together, before a sibling whose name only extends the folder’s', () => {
    expect(['docs-old.adoc', 'docs/z.adoc', 'docs/a.adoc'].toSorted(compareFilePaths)).toEqual([
      'docs/a.adoc',
      'docs/z.adoc',
      'docs-old.adoc',
    ]);
  });
});
