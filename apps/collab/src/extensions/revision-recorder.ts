import * as Y from 'yjs';
import type { Extension, afterLoadDocumentPayload } from '@hocuspocus/server';
import type { Logger } from 'pino';
import { AgentGrantId, ProjectId, UserId, YjsStateId } from '@asciidocollab/domain';
import type { RecordRevisionUseCase, JournaledEdit, RevisionAuthor } from '@asciidocollab/domain';
import { isPresenceRoom, parseContentRoom } from '@asciidocollab/shared';
import { LIVE_ATTRIBUTION_CONTEXT_KEY } from '../yjs-live-document-gateway.js';

/** The Y.Text name the editor binding and persistence use for document content. */
const CODEMIRROR_TEXT = 'codemirror';

/** One operation of a Y.Text change. */
interface DeltaOperation {
  readonly insert?: unknown;
  readonly delete?: number;
  readonly retain?: number;
}

/**
 * Turns a Y.Text change into edits in the coordinates of the text before it.
 *
 * @param delta - The change's operations, in order.
 * @param removedText - Everything the change removed, in the order it was in the text.
 * @returns Ordered, non-overlapping edits with what each removed; adjacent deletes and inserts merge into one.
 */
export function editsFromDelta(delta: readonly DeltaOperation[], removedText: string): JournaledEdit[] {
  const edits: JournaledEdit[] = [];
  let at = 0;
  let taken = 0;
  for (const operation of delta) {
    if (operation.retain !== undefined) {
      at += operation.retain;
      continue;
    }
    const insert = typeof operation.insert === 'string' ? operation.insert : '';
    const count = operation.delete ?? 0;
    const removed = removedText.slice(taken, taken + count);
    taken += count;
    const last = edits.at(-1);
    if (last !== undefined && last.to === at) {
      edits[edits.length - 1] = { from: last.from, to: at + count, insert: last.insert + insert, removed: last.removed + removed };
    } else {
      edits.push({ from: at, to: at + count, insert, removed });
    }
    at += count;
  }
  return edits.filter((edit) => edit.to > edit.from || edit.insert !== '');
}

/**
 * Reads what a Y.Text change removed. The text is still in the document while it is observed; Yjs drops it
 * right after. An embedded object, which the editor never makes, stands as one replacement character.
 *
 * @param event - The change, as its observer gets it.
 * @returns The removed characters, in the order they were in the text.
 */
function removedBy(event: Y.YTextEvent): string {
  const removed: string[] = [];
  for (let item = event.target._start; item !== null; item = item.right) {
    if (!event.deletes(item) || event.adds(item) || !item.countable) continue;
    removed.push(item.content instanceof Y.ContentString ? item.content.str : '\u{FFFC}');
  }
  return removed.join('');
}

/**
 * Reads a string field of an unknown record.
 *
 * @param value - Anything.
 * @param key - Name of the field to read.
 * @returns The field when it is a string, else null.
 */
function stringField(value: unknown, key: string): string | null {
  if (typeof value !== 'object' || value === null || !(key in value)) return null;
  const field: unknown = Reflect.get(value, key);
  return typeof field === 'string' ? field : null;
}

/**
 * Names who made a transaction: the signed-in person of a WebSocket connection, or the attribution a
 * live-gateway write carries in its direct connection's context.
 *
 * @param origin - The transaction's origin, as Hocuspocus sets it.
 * @returns The author, or null when nobody can be named (a reference rewrite, a git landing).
 */
export function authorOf(origin: unknown): RevisionAuthor | null {
  if (typeof origin !== 'object' || origin === null || !('source' in origin)) return null;
  if (origin.source === 'connection' && 'connection' in origin) {
    const connection: unknown = origin.connection;
    const context: unknown = typeof connection === 'object' && connection !== null ? Reflect.get(connection, 'context') : null;
    const userId = stringField(context, 'userId');
    return userId === null ? null : { kind: 'user', userId: UserId.create(userId), grantId: null };
  }
  if (origin.source === 'local' && 'context' in origin) {
    const context: unknown = origin.context;
    const attribution: unknown = typeof context === 'object' && context !== null ? Reflect.get(context, LIVE_ATTRIBUTION_CONTEXT_KEY) : null;
    const userId = stringField(stringFieldHolder(attribution, 'userId'), 'value');
    if (userId === null) return null;
    const grantId = stringField(stringFieldHolder(attribution, 'grantId'), 'value');
    return grantId === null
      ? { kind: 'user', userId: UserId.create(userId), grantId: null }
      : { kind: 'agent', userId: UserId.create(userId), grantId: AgentGrantId.create(grantId) };
  }
  return null;
}

/**
 * Reads a nested object field of an unknown record.
 *
 * @param value - Anything.
 * @param key - Name of the field to read.
 * @returns The field's value, or null.
 */
function stringFieldHolder(value: unknown, key: string): unknown {
  if (typeof value !== 'object' || value === null || !(key in value)) return null;
  return Reflect.get(value, key);
}

/** What the recorder needs. */
export interface RevisionRecorderOptions {
  /** Journals each change. */
  readonly recordRevision: Pick<RecordRevisionUseCase, 'execute'>;
  /** Where a failed journal write is reported. */
  readonly logger: Logger;
}

/**
 * Hocuspocus extension that journals every change of a document's text with its author: it observes the
 * text from the moment the room is loaded and hands each change to the `RecordRevision` use case. Only
 * translates; the journal rules live in the domain.
 */
export class RevisionRecorderExtension implements Extension {
  /**
   * Runs before every other extension, so the text is observed before anything else changes it once it
   * is loaded: a file saved while the room was closed, taken in then, is journaled as a change nobody made.
   */
  readonly priority = 1000;

  /**
   * @param options - The use case and the logger.
   */
  constructor(private readonly options: RevisionRecorderOptions) {}

  /**
   * Starts observing a document room's text once it is loaded.
   *
   * @param payload - The loaded room's name and document.
   * @returns Once the observer is attached.
   */
  async afterLoadDocument(payload: afterLoadDocumentPayload): Promise<void> {
    if (isPresenceRoom(payload.documentName)) return;
    const room = parseContentRoom(payload.documentName);
    if (room === null) return;
    const document = { projectId: ProjectId.create(room.projectId), yjsStateId: YjsStateId.create(room.yjsStateId) };
    const text: Y.Text = payload.document.getText(CODEMIRROR_TEXT);
    text.observe((event, transaction) => {
      const edits = editsFromDelta(event.delta, removedBy(event));
      if (edits.length === 0) return;
      this.options.recordRevision.execute({ document, author: authorOf(transaction.origin), edits }).catch((error: unknown) => {
        this.options.logger.error({ err: error, room: payload.documentName }, 'journaling a change failed');
      });
    });
  }
}
