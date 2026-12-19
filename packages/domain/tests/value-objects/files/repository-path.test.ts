import {
  hasReservedMetadataSegment,
  isProjectContentPath,
  isReservedMetadataName,
  toRepositoryRelativePath,
} from '../../../src/value-objects/files/repository-path';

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

  it('refuses a path into the platform’s own metadata', () => {
    expect(toRepositoryRelativePath('/.git/config')).toBeNull();
    expect(toRepositoryRelativePath('chapters/.collab/state.bin')).toBeNull();
  });
});

describe('isReservedMetadataName', () => {
  it.each(['.git', '.GIT', '.Git', '.git.', '.git ', '.git. .', '.git::$INDEX_ALLOCATION', 'git~1', 'GIT~1', '.g\u200Cit', '.collab', '.COLLAB'])(
    'recognises %j',
    (name) => {
      expect(isReservedMetadataName(name)).toBe(true);
    },
  );

  it.each(['', '.gitignore', '.gitattributes', '.github', 'git', 'mygit', '.collaboration', 'HEAD', 'config', '...'])(
    'leaves the ordinary name %j alone',
    (name) => {
      expect(isReservedMetadataName(name)).toBe(false);
    },
  );
});

describe('hasReservedMetadataSegment', () => {
  it('finds a reserved name at any depth, with either separator', () => {
    expect(hasReservedMetadataSegment('/chapters/.Git/config')).toBe(true);
    expect(hasReservedMetadataSegment(String.raw`.git\config`)).toBe(true);
    expect(hasReservedMetadataSegment('/chapters/.gitignore')).toBe(false);
  });
});

describe('isProjectContentPath', () => {
  it.each(['guide.adoc', 'chapters/intro.adoc', '..config.adoc', 'HEAD', 'a b/ä.adoc'])('accepts %j', (path) => {
    expect(isProjectContentPath(path)).toBe(true);
  });

  it.each(['', '.', '/guide.adoc', './guide.adoc', 'a//b', 'a/./b', 'a/', 'a/../b', 'a\0b', '.git', 'a/.GIT/b'])(
    'refuses %j',
    (path) => {
      expect(isProjectContentPath(path)).toBe(false);
    },
  );
});
