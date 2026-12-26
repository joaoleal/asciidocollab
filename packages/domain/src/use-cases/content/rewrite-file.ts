import { restoreLineEndings } from '@asciidocollab/asciidoc-core';
import { ProjectId } from '../../value-objects/ids/project-id';
import { FileNode } from '../../entities/file-node';
import { FileNodeRepository } from '../../ports/file-tree/file-node.repository';
import { CollaborativeContentEditor } from '../../ports/storage/collaborative-content-editor';
import { TextEdit } from '../../text/carry-over';
import { textVersion } from '../../text/text-version';
import { LiveContentDeps, ResolvedFileContent, resolveFileContent } from './live-content';
import { FoundPlaces, editsOfSameText } from './same-text-places';

/**
 * How often a file that changes under a rewrite is scanned. A round takes a few milliseconds, less than
 * people pause between two keys. In a file that never rests, the last round has the places moved along
 * with what was typed since that scan.
 */
const MAX_ROUNDS = 5;

/** What a rewrite needs: where files are read from, and the way into collaborative documents. */
export interface RewriteFileDeps extends LiveContentDeps {
  /** Keeps a file in its place while it is written. */
  fileNodeRepo: Pick<FileNodeRepository, 'findById' | 'whileInPlace'>;
  /** Changes a collaborative document through its live text. Without it every file is written directly. */
  collaborativeContentEditor?: CollaborativeContentEditor;
}

/** A file whose text was scanned for places to change. */
export interface FileToRewrite {
  /** The file's node in the project tree. */
  readonly node: FileNode;
  /** What the scan read. */
  readonly scanned: ResolvedFileContent;
  /** The places the scan found. */
  readonly places: FoundPlaces;
  /**
   * Scans another text of the same file.
   *
   * @param content - The text, with `\n` line breaks.
   * @returns The places to change in it.
   */
  readonly scan: (content: string) => FoundPlaces;
}

/** What became of a file: rewritten in so many places, or left as it is. */
export type FileRewriteOutcome =
  | {
      readonly kind: 'rewritten';
      /** How many places were changed. */
      readonly places: number;
      /** How many places fewer that is than the scan had found, because someone edited them away. */
      readonly gone: number;
      /** How many of those are there but were left as they are, because someone was typing in them. */
      readonly typedIn: number;
    }
  | {
      readonly kind: 'left';
      /** Why, as the end of a sentence. */
      readonly reason: string;
      /** What went wrong, when the file could not be read or written. */
      readonly error?: Error;
    };

/** The edits in order, without one that reaches into the one before it. */
function inOrder(edits: readonly TextEdit[]): TextEdit[] {
  const ordered: TextEdit[] = [];
  for (const edit of edits.toSorted((a, b) => a.from - b.from)) {
    if (edit.from >= (ordered.at(-1)?.to ?? 0)) ordered.push(edit);
  }
  return ordered;
}

/**
 * Makes edits in a text.
 *
 * @param text - The text they were worked out on.
 * @param edits - The edits in any order; one that overlaps an earlier place is left out.
 * @returns The text with the edits made.
 */
export function applyEdits(text: string, edits: readonly TextEdit[]): string {
  let result = '';
  let at = 0;
  for (const { from, to, insert } of inOrder(edits)) {
    result += text.slice(at, from) + insert;
    at = to;
  }
  return result + text.slice(at);
}

/**
 * Changes the places a scan found in a file, and nothing else. People may edit the file between the scan
 * and the write, so the edits are made only in the very text they were worked out on; when the file holds
 * another one by then, that text is scanned and tried instead. A collaborative document is changed
 * through its live text: writing its file would be undone by the next write-back.
 *
 * @param deps - The stores and the way into collaborative documents.
 * @param projectId - The project the file is in.
 * @param file - The file, what was found in it, and how to look again.
 * @returns How many places were changed, or why the file was left alone.
 */
export async function rewriteFile(deps: RewriteFileDeps, projectId: ProjectId, file: FileToRewrite): Promise<FileRewriteOutcome> {
  try {
    return await rewriteInRounds(deps, projectId, file);
  } catch (error_) {
    // The other files of the rename can still be rewritten.
    const error = error_ instanceof Error ? error_ : new Error(String(error_));
    deps.logger?.warn('Could not rewrite a file', { path: file.node.path.value, error: error.message });
    return { kind: 'left', reason: 'it could not be read or written', error };
  }
}

async function rewriteInRounds(deps: RewriteFileDeps, projectId: ProjectId, file: FileToRewrite): Promise<FileRewriteOutcome> {
  const placesIn = ({ content, document }: ResolvedFileContent, places: FoundPlaces): TextEdit[] =>
    inOrder(document && deps.collaborativeContentEditor ? [...places.edits, ...editsOfSameText(content, places)] : places.edits);
  let current = file.scanned;
  let edits = placesIn(current, file.places);
  const found = edits.length;
  const rewritten = (typedIn = 0): FileRewriteOutcome =>
    edits.length === typedIn
      ? { kind: 'left', reason: typedIn === 0 ? 'someone changed the text meanwhile, and no place to rewrite is left in it' : 'someone was typing in every place to rewrite' }
      : { kind: 'rewritten', places: edits.length - typedIn, gone: Math.max(typedIn, found - edits.length + typedIn), typedIn };
  for (let round = 1; round <= MAX_ROUNDS; round += 1) {
    if (round > 1) edits = placesIn(current, file.scan(current.content));
    if (edits.length === 0) return rewritten();

    if (current.document && deps.collaborativeContentEditor) {
      const applied = await deps.collaborativeContentEditor.applyEdits(projectId, current.document.yjsStateId, {
        baseVersion: textVersion(current.content),
        edits,
        ...(round === MAX_ROUNDS && { baseText: current.content }),
      });
      // No write to the file instead: a live document would overwrite it with its next write-back.
      if (!applied.success) {
        deps.logger?.warn('Could not change a live document', { path: file.node.path.value, error: applied.error.message });
        return { kind: 'left', reason: 'the collaboration server did not confirm the change, so check whether it was made' };
      }
      if (applied.value.kind === 'applied') return rewritten(applied.value.leftOut);
      current = { ...current, content: applied.value.text };
      continue;
    }

    // The file may have been saved, renamed, deleted, or opened for the first time since it was scanned.
    const node = await deps.fileNodeRepo.findById(file.node.id);
    const now = node && (await resolveFileContent(deps, projectId, node));
    if (now === null) {
      const elsewhere = node && (await deps.fileNodeRepo.whileInPlace(node.id, async (path) => !path.equals(node.path)));
      if (elsewhere?.value) continue;
      return { kind: 'left', reason: 'the file is gone' };
    }
    if (now.original !== current.original || (now.document && deps.collaborativeContentEditor)) {
      current = now;
      continue;
    }
    const next = restoreLineEndings(applyEdits(current.content, edits), current.original);
    let isWritten = false;
    try {
      const turn = await deps.fileNodeRepo.whileInPlace(file.node.id, async (path) => {
        const stored = await deps.fileStore.read(projectId, path);
        // Saved while this waited for its turn: it is scanned again.
        if (now.document === null && stored?.toString('utf8') !== now.original) return;
        await deps.fileStore.write(projectId, path, Buffer.from(next, 'utf8'));
        isWritten = true;
      });
      if (turn === null) return { kind: 'left', reason: 'the file is gone' };
    } catch (error) {
      if (!isWritten) throw error;
      deps.logger?.warn('A file was rewritten but the database did not confirm its place', { path: file.node.path.value, error });
    }
    if (isWritten) return rewritten();
  }
  return { kind: 'left', reason: 'the text kept changing' };
}

/**
 * Says which places of a rewritten file were not changed, and why.
 *
 * @param outcome - What became of the file.
 * @param path - The file's path, for the reader.
 * @returns The sentence, or null when every place was changed.
 */
export function goneWarning(outcome: FileRewriteOutcome, path: string): string | null {
  if (outcome.kind === 'left' || outcome.gone === 0) return null;
  const { gone, typedIn } = outcome;
  const were = gone === 1 ? 'was' : 'were';
  const places = `${gone === 1 ? '1 place' : `${gone} places`} in ${path}`;
  if (typedIn === 0) return `${places} could not be found again: someone changed the text meanwhile.`;
  return typedIn === gone
    ? `${places} ${were} left unchanged: someone was typing there.`
    : `${places} ${were} left unchanged or could not be found again: someone was typing there.`;
}
