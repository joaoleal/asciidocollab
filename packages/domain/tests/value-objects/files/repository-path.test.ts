import { toRepositoryRelativePath } from '../../../src/value-objects/files/repository-path';

describe('toRepositoryRelativePath', () => {
  it('leaves an already repository-relative path unchanged', () => {
    expect(toRepositoryRelativePath('chapters/intro.adoc')).toBe('chapters/intro.adoc');
  });

  it("strips the file tree's leading slash so git receives a repository-relative path", () => {
    expect(toRepositoryRelativePath('/guide.adoc')).toBe('guide.adoc');
    expect(toRepositoryRelativePath('/chapters/intro.adoc')).toBe('chapters/intro.adoc');
  });

  it('strips every leading slash, not just the first', () => {
    expect(toRepositoryRelativePath('///guide.adoc')).toBe('guide.adoc');
  });

  it('refuses a path that is empty or names only the root', () => {
    expect(toRepositoryRelativePath('')).toBeNull();
    expect(toRepositoryRelativePath('/')).toBeNull();
  });

  it('refuses any parent-directory segment, wherever it appears', () => {
    expect(toRepositoryRelativePath('../etc/passwd')).toBeNull();
    expect(toRepositoryRelativePath('/../etc/passwd')).toBeNull();
    expect(toRepositoryRelativePath('chapters/../../outside.adoc')).toBeNull();
    expect(toRepositoryRelativePath('chapters/..')).toBeNull();
  });

  it('keeps a name that merely contains two dots', () => {
    expect(toRepositoryRelativePath('notes..v2.adoc')).toBe('notes..v2.adoc');
  });

  it('refuses a path carrying a NUL byte', () => {
    expect(toRepositoryRelativePath('guide.adoc\0x')).toBeNull();
  });
});
