import { isProseFile } from '@/lib/editor/prose-file';

describe('which text files hold prose', () => {
  it.each(['chapter.adoc', 'docs/README.md', 'notes.txt', 'guide.rst', 'README', 'LICENSE', 'docs/Changelog'])(
    'treats %s as prose',
    (path) => {
      expect(isProseFile(path)).toBe(true);
    },
  );

  it.each(['.gitignore', 'package.json', 'ci.yml', 'corporate-theme.yml', 'build.sh', 'Makefile', 'Dockerfile', 'src/app.js', '.editorconfig'])(
    'treats %s as code or configuration',
    (path) => {
      expect(isProseFile(path)).toBe(false);
    },
  );
});
