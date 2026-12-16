/* @jest-environment jsdom */
import { EditorState, type Extension } from '@codemirror/state';
import { LRLanguage, LanguageSupport, language } from '@codemirror/language';
import { fileHighlightingExtensions, loadFileLanguage, matchFileLanguage } from '@/lib/codemirror/file-language';
import { parser } from '@/lib/codemirror/asciidoc-parser.js';

function languageName(extensions: Extension): string | null {
  const state = EditorState.create({ doc: '', extensions });
  return state.facet(language)?.name ?? null;
}

describe('loadFileLanguage', () => {
  it('uses the editor AsciiDoc language for AsciiDoc files', async () => {
    expect(languageName(await loadFileLanguage('docs/chapter.adoc'))).toBe('asciidoc');
    expect(languageName(await loadFileLanguage('README.asciidoc'))).toBe('asciidoc');
  });

  it('loads the language a non-AsciiDoc file name matches', async () => {
    const stub = new LanguageSupport(LRLanguage.define({ name: 'stub-yaml', parser }));
    const load = jest.fn().mockResolvedValue(stub);
    expect(languageName(await loadFileLanguage('config/theme.yml', load))).toBe('stub-yaml');
    expect(load).toHaveBeenCalledWith(matchFileLanguage('config/theme.yml'));
  });

  it('falls back to plain text when the matched parser fails to load', async () => {
    const load = jest.fn().mockRejectedValue(new Error('chunk failed'));
    expect(languageName(await loadFileLanguage('config/theme.yml', load))).toBeNull();
  });

  it('falls back to plain text for an unknown file type', async () => {
    expect(languageName(await loadFileLanguage('notes.unknown-extension'))).toBeNull();
    expect(languageName(await loadFileLanguage('Makefile-ish'))).toBeNull();
  });
});

describe('matchFileLanguage', () => {
  it('matches other file types by name, never AsciiDoc ones', () => {
    expect(matchFileLanguage('config/theme.yml')?.name).toBe('YAML');
    expect(matchFileLanguage('docs/chapter.adoc')).toBeNull();
    expect(matchFileLanguage('notes.unknown-extension')).toBeNull();
  });
});

describe('fileHighlightingExtensions', () => {
  it('builds a state for both AsciiDoc and other files without throwing', () => {
    expect(() => EditorState.create({ doc: '= Title\n', extensions: fileHighlightingExtensions('a.adoc') })).not.toThrow();
    expect(() => EditorState.create({ doc: 'a: 1\n', extensions: fileHighlightingExtensions('a.yml') })).not.toThrow();
  });
});
