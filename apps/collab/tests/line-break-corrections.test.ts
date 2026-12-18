import pino from 'pino';
import * as Y from 'yjs';
import { FilesystemLineBreakRecoveryStore } from '@asciidocollab/infrastructure';
import {
  DocumentId,
  FilePath,
  ProjectId,
  ReviewAnchor,
  ReviewComment,
  ReviewCommentId,
  UserId,
  type LineBreakRecovery,
  type LineBreakRecoveryStore,
  type ReviewCommentRepository,
  YjsStateId,
} from '@asciidocollab/domain';
import { packRelativePositionPair, unpackRelativePositionPair } from '@asciidocollab/shared';
import { LineBreakCorrections } from '../src/line-break-corrections';
import { persistedDocumentFixture } from './helpers/persisted-document';

const INTRO = FilePath.create('/intro.adoc');
const AUTHOR = UserId.create('550e8400-e29b-41d4-a716-446655440001');
const PROJECT = ProjectId.create('770e8400-e29b-41d4-a716-446655440003');
const STATE = YjsStateId.create('11111111-e29b-41d4-a716-446655440111');

type Fixture = Awaited<ReturnType<typeof persistedDocumentFixture>>;

/** The review items of the one document, as the database would keep them. */
class ReviewItems implements ReviewCommentRepository {
  readonly items = new Map<string, ReviewComment>();
  updates = 0;
  async create(comment: ReviewComment): Promise<void> { this.items.set(comment.id.value, comment); }
  async findById(_projectId: ProjectId, id: ReviewCommentId): Promise<ReviewComment | null> { return this.items.get(id.value) ?? null; }
  async listByDocument(): Promise<ReviewComment[]> { return [...this.items.values()]; }
  async listByProject(): Promise<ReviewComment[]> { return [...this.items.values()]; }
  async update(comment: ReviewComment): Promise<void> { this.updates += 1; this.items.set(comment.id.value, comment); }
  async delete(_projectId: ProjectId, id: ReviewCommentId): Promise<void> { this.items.delete(id.value); }
  async deleteByDocument(): Promise<number> { return 0; }
  async deleteByProject(): Promise<number> { return 0; }
  async countByDocument(): Promise<number> { return this.items.size; }
  async countByProject(): Promise<number> { return this.items.size; }
}

/** How CodeMirror shows a text: every line break is one `\n`. */
function shownOf(raw: string): string {
  return raw.split(/\r\n?|\n/).join('\n');
}

/**
 * A document as the server of 58e05bd8 saved it: the file put in with its own line breaks, then edited
 * by an editor that applied its positions, which count a Windows line break as one character, to the
 * shared text unchanged.
 */
function savedByOldEditor(file: string, edit: (text: Y.Text, shown: string) => void, review?: (text: Y.Text, shown: string) => void) {
  const server = new Y.Doc();
  server.getText('codemirror').insert(0, file);
  const editor = new Y.Doc();
  Y.applyUpdate(editor, Y.encodeStateAsUpdate(server));
  const text = editor.getText('codemirror');
  edit(text, shownOf(text.toString()));
  review?.(text, shownOf(text.toString()));
  return Buffer.from(Y.encodeStateAsUpdate(editor));
}

/** Types `typed` one key at a time in front of `place`, at the offset the old editor had for it. */
function typeBefore(place: string, typed: string) {
  return (text: Y.Text, shown: string) => {
    const at = shown.indexOf(place);
    for (const [index, key] of [...typed].entries()) text.insert(at + index, key);
  };
}

/** An anchor taken the way the browser takes one: positions from the editor, quote from its text. */
function anchorAt(text: Y.Text, shown: string, from: number, to: number, context = 32): ReviewAnchor {
  return new ReviewAnchor(
    packRelativePositionPair(
      Y.encodeRelativePosition(Y.createRelativePositionFromTypeIndex(text, from)),
      Y.encodeRelativePosition(Y.createRelativePositionFromTypeIndex(text, to)),
    ),
    { prefix: shown.slice(Math.max(0, from - context), from), exact: shown.slice(from, to), suffix: shown.slice(to, to + context) },
    shown.slice(0, from).split('\n').length,
    null,
  );
}

function reviewItem(id: string, anchor: ReviewAnchor, resolved = false): ReviewComment {
  const item = new ReviewComment(
    ReviewCommentId.create(id),
    ProjectId.create('770e8400-e29b-41d4-a716-446655440003'),
    DocumentId.create('33333333-e29b-41d4-a716-446655440333'),
    null,
    'comment',
    'Look at this',
    AUTHOR,
    null,
    null,
    null,
    null,
    null,
    anchor,
  );
  if (resolved) item.resolveAsComment(AUTHOR);
  return item;
}

interface Opened {
  project: Fixture;
  store: LineBreakRecoveryStore;
  reviews: ReviewItems;
}

/** Saves `state` as the document's, with `file` on disk, and opens it on a server with the corrections. */
async function withSaved(
  state: Buffer,
  file: string,
  run: (opened: Opened) => Promise<void>,
  options: { reviews?: ReviewItems; store?: (root: string) => LineBreakRecoveryStore } = {},
): Promise<void> {
  const reviews = options.reviews ?? new ReviewItems();
  let store: LineBreakRecoveryStore | undefined;
  const corrections = {
    settle: (projectId: ProjectId, yjsStateId: YjsStateId, document: Y.Doc) => {
      store ??= options.store?.(project.storageRoot) ?? new FilesystemLineBreakRecoveryStore(project.storageRoot);
      return new LineBreakCorrections({
        recoveryStore: store,
        documentRepo: { findByYjsStateId: async () => project.document },
        reviewCommentRepo: reviews,
        logger: pino({ level: 'silent' }),
        now: () => new Date('2026-12-17T10:00:00.000Z'),
      }).settle(projectId, yjsStateId, document);
    },
  };
  const project = await persistedDocumentFixture(undefined, undefined, corrections);
  try {
    await project.fileStore.write(project.projectId, INTRO, Buffer.from(file, 'utf8'));
    await project.yjsStateStore.save(project.projectId, project.yjsStateId, state);
    store = options.store?.(project.storageRoot) ?? new FilesystemLineBreakRecoveryStore(project.storageRoot);
    await run({ project, store, reviews });
  } finally {
    await project.cleanup();
  }
}

/** Opens the room, which loads the saved state, and reads what the editor would show. */
async function open(project: Fixture): Promise<{ text: string; document: Y.Doc; close: () => Promise<void> }> {
  const connection = await project.server.hocuspocus.openDirectConnection(project.roomName);
  let text = '';
  let document = new Y.Doc();
  await connection.transact((loaded) => {
    document = loaded;
    text = loaded.getText('codemirror').toString();
  });
  return { text, document, close: () => connection.disconnect() };
}

/** Where an anchor's passage starts in `document`, and the line its hint names. */
function placeOf(item: ReviewComment | undefined, document: Y.Doc): { index: number | undefined; line: number | null | undefined } {
  const relativePos = item?.anchor?.relPos;
  const unpacked = relativePos ? unpackRelativePositionPair(relativePos) : null;
  const start = unpacked ? Y.createAbsolutePositionFromRelativePosition(Y.decodeRelativePosition(unpacked.start), document) : null;
  return { index: start?.index, line: item?.anchor?.lineHint };
}

const WINDOWS = 'one\r\ntwo\r\nthree\r\n';

describe('a document saved while editors miscounted Windows line breaks', () => {
  it('moves one character typed after a Windows line break back to where it was typed, keeping a copy first', async () => {
    const state = savedByOldEditor(WINDOWS, typeBefore('three', 'X'));
    await withSaved(state, WINDOWS, async ({ project, store }) => {
      const opened = await open(project);
      await opened.close();

      expect(opened.text).toBe('one\ntwo\nXthree\n');
      expect(await project.persistedText()).toBe('one\ntwo\nXthree\n');
      expect(await store.load(project.projectId, project.yjsStateId)).toEqual({
        verdict: 'repaired',
        recordedAt: new Date('2026-12-17T10:00:00.000Z'),
        asSaved: 'one\ntwoX\nthree\n',
        firstOpened: 'one\ntwo\nthree\n',
        repaired: 'one\ntwo\nXthree\n',
        replaced: null,
        reviewedAt: null,
      } satisfies LineBreakRecovery);
    });
  });

  it('leaves typing it cannot place for certain where it is, and keeps the file as may be affected', async () => {
    const state = savedByOldEditor(WINDOWS, typeBefore('three', 'new '));
    await withSaved(state, WINDOWS, async ({ project, store }) => {
      const opened = await open(project);
      await opened.close();

      // The text stays as it was saved; only its line breaks are settled.
      expect(opened.text).toBe('one\ntwonew \nthree\n');
      const copy = await store.load(project.projectId, project.yjsStateId);
      expect(copy).toMatchObject({ verdict: 'may-be-affected', firstOpened: 'one\ntwo\nthree\n', repaired: null });
      expect(copy?.asSaved).toBe(opened.text);
    });
  });

  it('keeps no copy of a document nobody edited, and only settles its line breaks', async () => {
    const state = savedByOldEditor(WINDOWS, () => {});
    await withSaved(state, WINDOWS, async ({ project, store }) => {
      const opened = await open(project);
      await opened.close();

      expect(opened.text).toBe('one\ntwo\nthree\n');
      expect(await store.list(project.projectId)).toEqual([]);
    });
  });

  it('changes nothing in the document while its copy cannot be kept, and fails the load', async () => {
    const document = new Y.Doc();
    Y.applyUpdate(document, savedByOldEditor(WINDOWS, typeBefore('three', 'X')));
    const corrections = new LineBreakCorrections({
      recoveryStore: { load: async () => null, list: async () => [], save: async () => { throw new Error('The disk is full'); } },
      documentRepo: { findByYjsStateId: async () => null },
      logger: pino({ level: 'silent' }),
    });

    await expect(corrections.settle(PROJECT, STATE, document)).rejects.toThrow('The disk is full');
    expect(document.getText('codemirror').toString()).toBe('one\r\ntwoX\r\nthree\r\n');
  });
});

/** `bb\r\n` after the editor deleted what it took for the line break, then typed between the b's. */
function damaged(): Buffer {
  return savedByOldEditor('bb\r\n', (text) => {
    text.delete(2, 1);
    text.insert(1, 'Y');
  });
}

describe('a document saved after editors that miscounted Windows line breaks deleted every carriage return', () => {
  it('keeps the file as may be affected, and leaves its text as it is', async () => {
    await withSaved(damaged(), 'bYb\n', async ({ project, store }) => {
      const opened = await open(project);
      await opened.close();

      expect(opened.text).toBe('bYb\n');
      expect(await store.load(project.projectId, project.yjsStateId)).toEqual({
        verdict: 'may-be-affected',
        recordedAt: new Date('2026-12-17T10:00:00.000Z'),
        asSaved: 'bYb\n',
        firstOpened: null,
        repaired: null,
        replaced: null,
        reviewedAt: null,
      } satisfies LineBreakRecovery);
    });
  });

  it('never replaces a copy kept before', async () => {
    await withSaved(damaged(), 'bYb\n', async ({ project, store }) => {
      const earlier: LineBreakRecovery = {
        verdict: 'repaired',
        recordedAt: new Date('2026-12-01T10:00:00.000Z'),
        asSaved: 'earlier\n',
        firstOpened: null,
        repaired: 'earlier!\n',
        replaced: null,
        reviewedAt: new Date('2026-12-02T10:00:00.000Z'),
      };
      await store.save(project.projectId, project.yjsStateId, earlier);
      const opened = await open(project);
      await opened.close();

      expect(await store.load(project.projectId, project.yjsStateId)).toEqual(earlier);
    });
  });

  it('looks only once, at the state the earlier server saved, and not at what is typed since', async () => {
    const state = savedByOldEditor('abc\n', () => {});
    await withSaved(state, 'abc\n', async ({ project, store }) => {
      const first = await open(project);
      await first.close();
      // Deleting the last character of the only line leaves the shape a deleted carriage return leaves.
      const editing = await project.server.hocuspocus.openDirectConnection(project.roomName);
      await editing.transact((document) => document.getText('codemirror').delete(2, 1));
      await editing.disconnect();
      const again = await open(project);
      await again.close();

      expect(again.text).toBe('ab\n');
      expect(await store.list(project.projectId)).toEqual([]);
    });
  });

  it('never suspects a document this server put the file into', async () => {
    const project = await persistedDocumentFixture(undefined, undefined, {
      settle: (projectId: ProjectId, yjsStateId: YjsStateId, document: Y.Doc) => new LineBreakCorrections({
        recoveryStore: new FilesystemLineBreakRecoveryStore(project.storageRoot),
        documentRepo: { findByYjsStateId: async () => project.document },
        logger: pino({ level: 'silent' }),
      }).settle(projectId, yjsStateId, document),
    });
    try {
      await project.fileStore.write(project.projectId, INTRO, Buffer.from('abc\n', 'utf8'));
      const editing = await project.server.hocuspocus.openDirectConnection(project.roomName);
      await editing.transact((document) => document.getText('codemirror').delete(2, 1));
      await editing.disconnect();
      const again = await open(project);
      await again.close();

      expect(again.text).toBe('ab\n');
      expect(await new FilesystemLineBreakRecoveryStore(project.storageRoot).list(project.projectId)).toEqual([]);
    } finally {
      await project.cleanup();
    }
  });
});

describe('review comments made in a file with Windows line breaks', () => {
  it('point at the quoted passage again, with its line, open and resolved alike', async () => {
    const reviews = new ReviewItems();
    const state = savedByOldEditor(WINDOWS, () => {}, (text, shown) => {
      const three = shown.indexOf('three');
      const two = shown.indexOf('two');
      void reviews.create(reviewItem('550e8400-e29b-41d4-a716-4466554400a1', anchorAt(text, shown, three, three + 5)));
      void reviews.create(reviewItem('550e8400-e29b-41d4-a716-4466554400a2', anchorAt(text, shown, two, two + 3), true));
    });
    await withSaved(state, WINDOWS, async ({ project }) => {
      const opened = await open(project);
      await opened.close();

      expect(placeOf(reviews.items.get('550e8400-e29b-41d4-a716-4466554400a1'), opened.document)).toEqual({ index: 8, line: 3 });
      expect(placeOf(reviews.items.get('550e8400-e29b-41d4-a716-4466554400a2'), opened.document)).toEqual({ index: 4, line: 2 });
      expect(reviews.items.get('550e8400-e29b-41d4-a716-4466554400a2')?.resolvedAt).not.toBeNull();
    }, { reviews });
  });

  it('take the occurrence of a repeated quote that the shift of one character per line break points to', async () => {
    const reviews = new ReviewItems();
    const file = 'ab\r\nab\r\nab\r\nab\r\n';
    const state = savedByOldEditor(file, () => {}, (text, shown) => {
      // No context to tell the four apart: only where the editor put it does.
      void reviews.create(reviewItem('550e8400-e29b-41d4-a716-4466554400a3', anchorAt(text, shown, 6, 8, 0)));
    });
    await withSaved(state, file, async ({ project }) => {
      const opened = await open(project);
      await opened.close();

      expect(placeOf(reviews.items.get('550e8400-e29b-41d4-a716-4466554400a3'), opened.document)).toEqual({ index: 6, line: 3 });
    }, { reviews });
  });

  it('stay where they are when two places are equally likely', async () => {
    const reviews = new ReviewItems();
    const file = 'xyx\r\n';
    const state = savedByOldEditor(file, () => {}, (text, shown) => {
      void reviews.create(reviewItem('550e8400-e29b-41d4-a716-4466554400a4', new ReviewAnchor(
        packRelativePositionPair(
          Y.encodeRelativePosition(Y.createRelativePositionFromTypeIndex(text, 1)),
          Y.encodeRelativePosition(Y.createRelativePositionFromTypeIndex(text, 2)),
        ),
        { prefix: '', exact: 'x', suffix: '' },
        1,
        null,
      )));
      expect(shown).toBe('xyx\n');
    });
    await withSaved(state, file, async ({ project }) => {
      const opened = await open(project);
      await opened.close();

      expect(reviews.updates).toBe(0);
    }, { reviews });
  });
});
