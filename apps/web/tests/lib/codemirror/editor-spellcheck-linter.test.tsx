import { EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { createSpellcheckLinter } from '@/lib/codemirror/editor-spellcheck-linter';
import { refreshGrammarLints } from '@/lib/codemirror/editor-grammar-linter';

// The real source loads a dictionary; this one only counts its runs, which is what is under test.
const mockRuns = { count: 0 };
jest.mock('@/lib/codemirror/asciidoc-spellcheck', () => ({
  asciidocSpellcheckSource: () => mockSpellcheckRun,
}));

/** Counts one run of the spell-check source and reports nothing. */
async function mockSpellcheckRun(): Promise<never[]> {
  mockRuns.count += 1;
  return [];
}

/** Spins the event loop so the lint plugin's scheduled run settles. */
async function settle(): Promise<void> {
  for (let index = 0; index < 5; index++) await new Promise((resolve) => setTimeout(resolve, 0));
}

describe('createSpellcheckLinter', () => {
  test('re-runs on a refresh request even when no grammar linter is installed', async () => {
    const view = new EditorView({
      state: EditorState.create({ doc: 'Some prose.\n', extensions: [createSpellcheckLinter(() => [], 'en', true)] }),
    });
    refreshGrammarLints(view);
    await settle();
    const before = mockRuns.count;

    refreshGrammarLints(view);
    await settle();

    expect(mockRuns.count).toBe(before + 1);
    view.destroy();
  });
});
