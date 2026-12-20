import { linter } from '@codemirror/lint';
import type { Extension } from '@codemirror/state';
import { asciidocSpellcheckSource } from '@/lib/codemirror/asciidoc-spellcheck';
import { grammarRefreshEffect } from '@/lib/codemirror/editor-grammar-linter';

/**
 * Builds the prose spell-check lint extension bound to the given ignore-list accessor, language, and
 * enabled flag. Shared by the initial extension assembly and the hook's live
 * compartment reconfigure so both produce an identical lint source.
 *
 * @param getSpellIgnore - Returns the current per-user spell-check ignore list.
 * @param language - Document language for spell-check (ISO 639-1).
 * @param enabled - When false, spell-check produces no diagnostics regardless of language.
 * @param getDefinedAttributeNames - Returns the lowercase attribute names the include tree defines.
 * @returns A CodeMirror lint extension for prose spell-check.
 */
export function createSpellcheckLinter(
  getSpellIgnore: () => string[],
  language: string,
  enabled: boolean,
  getDefinedAttributeNames?: () => ReadonlySet<string>,
): Extension {
  // A refresh request (an input outside the document changed) re-runs it too, as it does the grammar
  // check: with grammar off, nothing else would.
  return linter(asciidocSpellcheckSource(getSpellIgnore, language, enabled, getDefinedAttributeNames), {
    needsRefresh: (update) =>
      update.transactions.some((transaction) => transaction.effects.some((effect) => effect.is(grammarRefreshEffect))),
  });
}
