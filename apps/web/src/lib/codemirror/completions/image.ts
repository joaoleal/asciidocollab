import { referenceTargetFor, type ReferenceForm } from '@asciidocollab/asciidoc-core';
import type { CompletionSource, CompletionContext, CompletionResult, Completion } from '@codemirror/autocomplete';
import { isImageFile } from '@/lib/codemirror/asciidoc-image-extensions';
import { relativeImagePath, type AttributesAt } from '@/lib/asciidoc/include-path';

/**
 * Image path completion source factory — triggers after "image::" or "image:".
 * Filters paths to image extensions only. On accept, inserts path[] with cursor between [ and ].
 *
 * Offered paths are relativized to the image base directory — the project root joined with the
 * `:imagesdir:` in effect at the macro — so the inserted target resolves correctly under Asciidoctor's
 * image rules.
 *
 * @param paths - The project's file paths, or a getter for them.
 * @param getAttributes - Returns the attributes in effect at a position of the document.
 * @returns Offers, after `image::` or `image:`, the image files whose target starts with what is typed.
 */
export function createImageCompletionSource(
  paths: string[] | (() => string[]),
  getAttributes: AttributesAt = () => new Map(),
): CompletionSource {
  return (context: CompletionContext): CompletionResult | null => {
    // Match after 'image::' (block) or 'image:' (inline, not followed by another colon)
    const match = context.matchBefore(/image::?[^\n["]*/);
    if (!match) return null;

    // Reject matches that are preceded by an identifier character — e.g. "notimage::"
    // should not trigger, only standalone "image::" at a macro boundary.
    if (match.from > 0) {
      const charBefore = context.state.sliceDoc(match.from - 1, match.from);
      if (/[a-zA-Z0-9_]/.test(charBefore)) return null;
    }

    // Determine prefix after the trigger
    const text = match.text;
    const triggerLength = text.startsWith('image::') ? 'image::'.length : 'image:'.length;
    const prefix = text.slice(triggerLength);

    const attributes = getAttributes(match.from, context.state.doc.toString());
    const currentPaths = (typeof paths === 'function' ? paths() : paths).map((p) => relativeImagePath(p, attributes));
    const filtered = currentPaths.filter((p) => isImageFile(p) && p.startsWith(prefix));

    const form: ReferenceForm = text.startsWith('image::') ? 'block-image' : 'inline-image';
    // A file no target can name (a name holding `%20`) is left out: written as it is, it would name
    // a different file. The list shows the path; the macro gets it escaped where its syntax requires.
    const options: Completion[] = filtered.flatMap((label) => {
      const written = referenceTargetFor(label, form);
      if (!written.ok) return [];
      const { target } = written;
      return [{
        label,
        type: 'file',
        apply: (view, _completion, from, to) => {
          view.dispatch({
            changes: { from, to, insert: `${target}[]` },
            selection: { anchor: from + target.length + 1 },
          });
        },
      }];
    });

    return {
      from: match.from + triggerLength,
      options,
      filter: false,
    };
  };
}
