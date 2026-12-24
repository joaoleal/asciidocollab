import pino from 'pino';
import * as Y from 'yjs';
import {
  YjsStateStore,
  ProjectFileStore,
  DocumentRepository,
  FileNodeRepository,
  GitContentChangeMonitor,
  ProjectContentWrites,
  FilePath,
  ProjectId,
  YjsStateId,
  restoreLineEndings,
} from '@asciidocollab/domain';
import type { FileTexts, HeldWritebacks } from '../apply-edits.js';
import { SAVED_BY_CALLER, fileMovedOn, rememberFileBytes, syncedText } from '../file-digest.js';
import { takeInFile, type FileTakeIn } from '../file-take-in.js';
import { rememberedLineEnding, seedFromFile } from '../line-endings.js';
import { parseRoomName } from '../server.js';
import { isPresenceRoom, COLLAB_TEXT_NAME } from '@asciidocollab/shared';

// Hocuspocus delivers a `Y.Doc` (its `Document` extends `Y.Doc`) to the load/store hooks. A single
// resolved yjs version guarantees this is the same Y instance, so a normal ESM import
// replaces the prior `createRequire('yjs')` CJS workaround.
interface LoadPayload {
  documentName: string;
  document: Y.Doc;
}

interface StorePayload {
  documentName: string;
  document: Y.Doc;
}

/** How often a waiting file is looked at again, to write it soon after git is done. */
const HELD_WRITE_RETRY_MS = 500;

/**
 * How long a write stays whose document was deleted, before what it left is removed; also the pause between
 * two attempts at that. Creating, uploading or renaming a file puts its bytes in place first and records it
 * after, so a path without a record may be a file that is just being created, and its bytes may be the very
 * same. By then its record is there: one insert for a new file, one save per file inside for a folder that
 * moved. So are those of the demo project, which is deleted and built again under the same ids.
 */
const LOOK_AGAIN_MS = 30_000;

/** How often a removal that fails is tried, ten minutes in all, before what was left stays for good. */
const LOOKS = 20;

/** Why a save fails whose document or file was deleted. */
const SAVED_DOCUMENT_GONE = 'The saved document has no file';

const logger = pino();

/** What a write may have left on disk of a document that was deleted. */
interface LeftBehind {
  projectId: ProjectId;
  yjsStateId: YjsStateId;
  /** What it wrote where, when it wrote the file. */
  file?: { path: FilePath; content: Buffer };
}

/**
 * Hocuspocus extension that persists Yjs state and syncs file content.
 *
 * The files are also git's working tree. While git is at work in a project, only the Yjs state is
 * saved: writing the file then would put the old text back over what git just brought in. The file
 * waits until the git action has landed its result in the document, or is over. Every file write is
 * announced, so that git in turn waits for one that had begun before it.
 *
 * A document holds its text with `\n` line breaks, whatever the file has: that is how the editor counts.
 * The file's own line endings are put back each time it is written, line by line as they are in it.
 *
 * A save through the API is handed to this server, which lands it in the document and writes the file
 * itself ({@link writeSaved}). All the same, a document remembers the bytes it last took from its file or
 * wrote to it, so that a file changed some other way is never written over: a room that loads a saved
 * state its file has moved on from takes the file's text in, as a change nobody made, which tells agents
 * to read again; and a write-back that finds the file moved on takes it in first and writes both. Neither
 * side is ever dropped (see `takeInFile`).
 *
 * A file or project can be deleted while its text is being written. The deletion removes the records first
 * and what is on disk after, so every write looks at the records once it is made. When they are gone it
 * counts as not made, and what it left is removed a while later, if the records are still gone then. Only
 * records that are truly gone count: a database that does not answer never costs anyone their text.
 */
export class PersistenceExtension implements HeldWritebacks, FileTexts {
  private readonly held = new Set<string>();
  private readonly writing = new Map<string, Promise<void>>();
  /** The file a document being loaded has to take in, as the load found it. */
  private readonly movedOn = new WeakMap<Y.Doc, Buffer>();
  /** What a waiting write put into a room's file from its saved state, for the room to remember next. */
  private readonly writtenFromSavedState = new Map<string, Buffer>();
  /** The looks still to come at what writes of deleted documents left. */
  private readonly looks = new Set<NodeJS.Timeout>();
  private isStopped = false;
  private retry: NodeJS.Timeout | undefined;

  /**
   * Creates a PersistenceExtension wired to the given repositories and stores.
   *
   * @param yjsStateStore - Where the live state of each document is kept.
   * @param projectFileStore - The plain-text files that mirror the documents.
   * @param documentRepo - Finds the document behind a room.
   * @param fileNodeRepo - Finds the document's current path.
   * @param gitActivity - Tells whether git is at work in a project's files; left out where none can be.
   * @param contentWrites - Announces file writes to git; left out where none can be at work.
   */
  constructor(
    private readonly yjsStateStore: YjsStateStore,
    private readonly projectFileStore: ProjectFileStore,
    private readonly documentRepo: DocumentRepository,
    private readonly fileNodeRepo: FileNodeRepository,
    private readonly gitActivity?: GitContentChangeMonitor,
    private readonly contentWrites?: ProjectContentWrites,
  ) {}

  private async resolveFilePath(yjsStateId: YjsStateId): Promise<FilePath | null> {
    const document = await this.documentRepo.findByYjsStateId(yjsStateId);
    if (!document) return null;
    const fileNode = await this.fileNodeRepo.findById(document.fileNodeId);
    return fileNode?.path ?? null;
  }

  /** Whether a document or its file was deleted; null when the database does not answer. */
  private async isGone(yjsStateId: YjsStateId): Promise<boolean | null> {
    try {
      return (await this.resolveFilePath(yjsStateId)) === null;
    } catch (error) {
      logger.warn({ err: error, yjsStateId: yjsStateId.value }, 'Could not see whether a document still exists; its text is kept');
      return null;
    }
  }

  /**
   * Makes a write and looks whether its document is still there. If not, what it left is removed later, and
   * a write that failed is no failure: its folder may have gone with the document.
   *
   * @returns False when the document is gone.
   */
  private async writeUnlessGone(written: LeftBehind, write: () => Promise<void>): Promise<boolean> {
    const failure = await write().then(
      () => null,
      (error: unknown) => ({ error }),
    );
    const isGone = await this.isGone(written.yjsStateId);
    if (isGone !== false) this.lookAgainLater(written, LOOKS);
    if (isGone) return false;
    if (failure) throw failure.error;
    return true;
  }

  private lookAgainLater(left: LeftBehind, looks: number): void {
    if (this.isStopped) return;
    const timer = setTimeout(() => {
      this.looks.delete(timer);
      void this.lookAgain(left, looks);
    }, LOOK_AGAIN_MS);
    timer.unref();
    this.looks.add(timer);
  }

  /** Removes what a write left, or tries again later as long as there are looks left. */
  private async lookAgain(left: LeftBehind, looks: number): Promise<void> {
    const { projectId } = left;
    const look = async (): Promise<boolean> => {
      // Unlike a save, a removal has to be sure: git may be putting a file there that has no record yet.
      if (await this.gitActivity?.isChangingContent(projectId)) return false;
      await this.removeIfGone(left);
      return true;
    };
    try {
      // Git waits for a removal as it does for a write. A deleted project can not be told of one, and git
      // has nothing left there.
      const recorded = await this.recordedPaths(projectId);
      const isDone = await (recorded.size > 0 && this.contentWrites ? this.contentWrites.during(projectId, look) : look());
      // Waiting for git uses up no look.
      if (!isDone) this.lookAgainLater(left, looks);
    } catch (error) {
      if (looks > 1) {
        this.lookAgainLater(left, looks - 1);
        return;
      }
      logger.error(
        { err: error, projectId: projectId.value, yjsStateId: left.yjsStateId.value, path: left.file?.path.value },
        'Could not remove what a write left of a deleted document; it stays on disk',
      );
    }
  }

  /** The paths of a project's files and folders; none, not even `/`, once it is deleted. */
  private async recordedPaths(projectId: ProjectId): Promise<ReadonlySet<string>> {
    const nodes = await this.fileNodeRepo.findByProjectId(projectId);
    return new Set(nodes.map((node) => node.path.value));
  }

  /**
   * Removes what a write left of a document that has no record now: its state, its file unless the path or the
   * bytes are another's by now, and the folders around it that are empty. Nothing else goes, also when the
   * project is deleted: it may be about to be rebuilt, and every late write removes its own part.
   */
  private async removeIfGone({ projectId, yjsStateId, file }: LeftBehind): Promise<void> {
    if ((await this.resolveFilePath(yjsStateId)) !== null) return;
    await this.yjsStateStore.delete(projectId, yjsStateId);
    let recorded = await this.recordedPaths(projectId);
    if (file && !recorded.has(file.path.value)) {
      const inFile = await this.projectFileStore.read(projectId, file.path);
      if (inFile?.equals(file.content)) await this.projectFileStore.remove(projectId, file.path);
    }
    // From the inside out, up to the first that is in the project or holds anything. The last is the
    // project's own, which is in every project there is. A folder is made before its record, so the records
    // are read again for each.
    const folders = file?.path.value.split('/').slice(1, -1) ?? [];
    for (let depth = folders.length; depth >= 0; depth -= 1) {
      const folder = `/${folders.slice(0, depth).join('/')}`;
      recorded = await this.recordedPaths(projectId);
      if (recorded.has(folder) || !(await this.projectFileStore.removeEmptyDirectory(projectId, FilePath.create(folder)))) break;
    }
    logger.info({ projectId: projectId.value, yjsStateId: yjsStateId.value }, 'Removed what a write left of a deleted document');
  }

  /** Loads existing Yjs state or bootstraps from file content on first open. */
  async onLoadDocument({ documentName, document }: LoadPayload): Promise<void> {
    // Feature 024: a presence room has no backing document — nothing to load (and parseRoomName
    // would reject its `presence/<projectId>` name). Presence carries only awareness, no content.
    if (isPresenceRoom(documentName)) return;
    const { projectId, yjsStateId } = parseRoomName(documentName);
    const state = await this.yjsStateStore.load(projectId, yjsStateId);
    if (state) {
      Y.applyUpdate(document, state);
      // Notes what the loaded text has in common with its file while it is plain to see, before anyone types.
      syncedText(document);
      const inFile = await this.fileTheDocumentHasToTakeIn(documentName, projectId, yjsStateId, document);
      if (inFile !== null) this.movedOn.set(document, inFile);
      return;
    }

    const filePath = await this.resolveFilePath(yjsStateId);
    if (!filePath) return;

    const content = await this.projectFileStore.read(projectId, filePath);
    if (!content) return;

    seedFromFile(document, content.toString('utf8'));
    rememberFileBytes(document, content);
    await this.saveState(projectId, yjsStateId, document);
  }

  /**
   * Takes into a loaded document the file that was saved some other way while its room was closed. It runs
   * once the room observes its text, so the change is journaled as one nobody made, and agents holding a
   * version of the older text are told to read again.
   */
  async afterLoadDocument({ documentName, document }: LoadPayload): Promise<void> {
    const inFile = this.movedOn.get(document);
    if (inFile === undefined) return;
    this.movedOn.delete(document);
    this.logTakeIn(documentName, takeInFile(document, inFile), 'its room was closed');
  }

  /** Says how a file that moved on came in; keeping both is an error a person has to tidy up. */
  private logTakeIn(documentName: string, how: FileTakeIn, when: string): void {
    if (how === 'kept-both') {
      logger.error(
        { documentName },
        `The file was saved while ${when}, and the document holds edits the file never got whose starting point is lost; the document keeps both texts`,
      );
    } else {
      logger.info({ documentName }, `The file was saved while ${when}; the document takes its change in`);
    }
  }

  /**
   * The file a saved state loaded into a room has to give way to: one saved some other way since the
   * state last saw it. Not while git is at work or a write waits for it: then the file lags behind the
   * document, and git's result reaches the document by its landing.
   */
  private async fileTheDocumentHasToTakeIn(
    documentName: string,
    projectId: ProjectId,
    yjsStateId: YjsStateId,
    document: Y.Doc,
  ): Promise<Buffer | null> {
    if (this.held.has(documentName)) return null;
    this.rememberWriteFromSavedState(documentName, document);
    const filePath = await this.resolveFilePath(yjsStateId);
    const inFile = filePath && (await this.projectFileStore.read(projectId, filePath));
    if (!inFile || !fileMovedOn(document, inFile)) return null;
    return (await this.gitIsAtWorkIn(projectId)) ? null : inFile;
  }

  /** Saves a document's state. Returns false when the document is gone. */
  private async saveState(projectId: ProjectId, yjsStateId: YjsStateId, document: Y.Doc): Promise<boolean> {
    return this.writeUnlessGone({ projectId, yjsStateId }, () =>
      this.yjsStateStore.save(projectId, yjsStateId, Buffer.from(Y.encodeStateAsUpdate(document))),
    );
  }

  /** Writes a document's file. Returns false when the document is gone. */
  private async writeFile(projectId: ProjectId, yjsStateId: YjsStateId, filePath: FilePath, content: Buffer): Promise<boolean> {
    // Asked again right before the write, which could land on a new file created at the path since.
    if (await this.isGone(yjsStateId)) return false;
    return this.writeUnlessGone({ projectId, yjsStateId, file: { path: filePath, content } }, () =>
      this.projectFileStore.write(projectId, filePath, content),
    );
  }

  /** The document's text as it goes into the file at that path, or went into one that is gone. */
  private async textFor(projectId: ProjectId, filePath: FilePath | null, document: Y.Doc): Promise<string> {
    const inFile = filePath && (await this.projectFileStore.read(projectId, filePath));
    return this.textOver(inFile || null, document);
  }

  /** The document's text with the line endings of the file it goes over. */
  private textOver(inFile: Buffer | null, document: Y.Doc): string {
    const text = document.getText(COLLAB_TEXT_NAME).toString();
    return restoreLineEndings(text, inFile?.toString('utf8') ?? '', rememberedLineEnding(document));
  }

  /**
   * Writes a document into its file, unless the file was saved some other way since the document last
   * took it or wrote it. Then the file is kept and the refusal logged: the document's text stays in its
   * saved state, and the next write-back or load of its room takes the file in. A live room takes such a
   * file in before it gets here ({@link tookInMovedOnFile}), so this guards against one changed in between.
   * A write that waited for git is git's own: git changed the file in the meantime, and its landing brings
   * that into the document.
   *
   * @returns The bytes the file holds from the document, or null when the file was kept or is deleted.
   */
  private async writeUnlessFileMovedOn(
    documentName: string,
    { projectId, yjsStateId }: { projectId: ProjectId; yjsStateId: YjsStateId },
    filePath: FilePath,
    document: Y.Doc,
    waitedForGit: boolean,
  ): Promise<Buffer | null> {
    const inFile = await this.projectFileStore.read(projectId, filePath);
    if (!waitedForGit && fileMovedOn(document, inFile)) {
      logger.error(
        { documentName, projectId: projectId.value, path: filePath.value },
        'The file changed since this document last took it or wrote it; keeping the file and not writing the document over it',
      );
      return null;
    }
    const content = Buffer.from(this.textOver(inFile, document), 'utf8');
    if (inFile?.equals(content)) return content;
    return (await this.writeFile(projectId, yjsStateId, filePath, content)) ? content : null;
  }

  /**
   * Has a document remember the bytes a waiting write put into its file from the saved state, which the
   * document itself did not see written.
   *
   * @returns True when that changed the document.
   */
  private rememberWriteFromSavedState(documentName: string, document: Y.Doc): boolean {
    const written = this.writtenFromSavedState.get(documentName);
    if (written === undefined) return false;
    this.writtenFromSavedState.delete(documentName);
    return rememberFileBytes(document, written, SAVED_BY_CALLER);
  }

  /**
   * The text a room's file will hold once the document is written to it.
   *
   * @param documentName - The room.
   * @param document - Its document, live or as it was saved.
   * @returns The document's text with the file's line endings.
   */
  async fileText(documentName: string, document: Y.Doc): Promise<string> {
    const { projectId, yjsStateId } = parseRoomName(documentName);
    return this.textFor(projectId, await this.resolveFilePath(yjsStateId), document);
  }

  /**
   * Tells whether a document's file still holds the bytes the document last took from it or wrote to it.
   *
   * @param documentName - The room.
   * @param document - Its document, as it was saved.
   * @returns False only when the document knows the bytes and the file holds others.
   */
  async matchesFile(documentName: string, document: Y.Doc): Promise<boolean> {
    return !fileMovedOn(document, await this.currentFile(documentName));
  }

  /**
   * Reads the file behind a room as it is now.
   *
   * @param documentName - The room.
   * @returns Its bytes, or null when the document or its file is gone.
   */
  async currentFile(documentName: string): Promise<Buffer | null> {
    const { projectId, yjsStateId } = parseRoomName(documentName);
    const filePath = await this.resolveFilePath(yjsStateId);
    return (filePath && (await this.projectFileStore.read(projectId, filePath))) || null;
  }

  /**
   * Saves Yjs state and syncs codemirror text to file storage. Observer writes are blocked at the
   * transport layer (the auth hook sets `connectionConfig.readOnly`), NOT here: onStoreDocument is a
   * document-level hook whose `context` does not reliably identify the writing connection, so
   * gating on `context.role` would risk silently dropping a legitimate editor's edits in a mixed
   * (editor + observer) room.
   */
  async onStoreDocument({ documentName, document }: StorePayload): Promise<void> {
    // Feature 024: a presence room has no backing document — never persist anything for it.
    if (isPresenceRoom(documentName)) return;
    const { projectId, yjsStateId } = parseRoomName(documentName);

    // Resolve the backing document FIRST. If it no longer exists (the file was deleted while its
    // room was still open), skip every write — re-saving the Yjs state blob here would resurrect
    // storage the delete just removed, leaving an orphan with no cleanup path.
    const filePath = await this.resolveFilePath(yjsStateId);
    if (!filePath) return;

    await this.inOrder(documentName, async () => {
      if (!(await this.saveState(projectId, yjsStateId, document))) return;

      let remembersOtherBytes = false;
      const isWritten = await this.unlessGitIsAtWork(projectId, [documentName], async () => {
        const waitedForGit = this.held.delete(documentName);
        remembersOtherBytes = this.rememberWriteFromSavedState(documentName, document);
        if (!waitedForGit && (await this.tookInMovedOnFile(documentName, projectId, filePath, document))) remembersOtherBytes = true;
        const written = await this.writeUnlessFileMovedOn(documentName, { projectId, yjsStateId }, filePath, document, waitedForGit);
        if (written !== null && rememberFileBytes(document, written, SAVED_BY_CALLER)) remembersOtherBytes = true;
      });
      if (!isWritten) this.hold(documentName);
      if (remembersOtherBytes) await this.saveState(projectId, yjsStateId, document);
    });
  }

  /**
   * Takes into a live document a file saved some other way since the document last took it or wrote it,
   * so that the write-back that follows holds both. The change is the caller's to save.
   *
   * @returns True when the file had moved on and the document took it in.
   */
  private async tookInMovedOnFile(documentName: string, projectId: ProjectId, filePath: FilePath, document: Y.Doc): Promise<boolean> {
    const inFile = await this.projectFileStore.read(projectId, filePath);
    if (inFile === null || !fileMovedOn(document, inFile)) return false;
    this.logTakeIn(documentName, takeInFile(document, inFile, SAVED_BY_CALLER), 'its room was loaded');
    return true;
  }

  /**
   * Writes a save the document has just taken into its file, byte for byte, in order with the room's own
   * write-backs, and has the document remember those bytes. While git is at work the file waits, as any
   * write does; the text is safe in the saved live state.
   *
   * @param documentName - The room.
   * @param document - Its document, which holds the saved text.
   * @param bytes - The save, as the file is to hold it.
   * @throws {Error} When the document or its file is gone, or the file or state could not be written.
   */
  async writeSaved(documentName: string, document: Y.Doc, bytes: Buffer): Promise<void> {
    const { projectId, yjsStateId } = parseRoomName(documentName);
    const filePath = await this.resolveFilePath(yjsStateId);
    if (!filePath) throw new Error(SAVED_DOCUMENT_GONE);
    await this.inOrder(documentName, async () => {
      const isWritten = await this.unlessGitIsAtWork(projectId, [documentName], async () => {
        this.held.delete(documentName);
        if (!(await this.writeFile(projectId, yjsStateId, filePath, bytes))) throw new Error(SAVED_DOCUMENT_GONE);
        // The file holds these bytes now, so those an earlier waiting write left to remember are out of date.
        this.writtenFromSavedState.delete(documentName);
        rememberFileBytes(document, bytes, SAVED_BY_CALLER);
      });
      if (!isWritten) this.hold(documentName);
      if (!(await this.saveState(projectId, yjsStateId, document))) throw new Error(SAVED_DOCUMENT_GONE);
    });
  }

  /**
   * Stops looking after waiting files. Their text is safe in the saved live state. What a deleted file left
   * behind stays then: removing it early could take a new file's bytes.
   */
  async onDestroy(): Promise<void> {
    this.isStopped = true;
    clearTimeout(this.retry);
    for (const look of this.looks) clearTimeout(look);
    this.looks.clear();
  }

  /**
   * Whether a room's file lags behind its document because git is at work.
   *
   * @param documentName - The room.
   * @returns True until the file has been written.
   */
  isHeld(documentName: string): boolean {
    return this.held.has(documentName);
  }

  /**
   * Writes waiting files now, whether or not git is at work, from the last saved live state.
   *
   * @param projectId - The project they belong to.
   * @param documentName - The one room to write; every room of the project when left out.
   * @throws {Error} If a file could not be written; it goes on waiting.
   */
  async writeHeld(projectId: string, documentName?: string): Promise<void> {
    const rooms = [...this.held].filter((room) =>
      documentName === undefined ? room.startsWith(`${projectId}/`) : room === documentName,
    );
    await Promise.all(rooms.map((room) => this.inOrder(room, () => this.writeFromSavedState(room))));
  }

  private async writeFromSavedState(documentName: string): Promise<void> {
    const { projectId, yjsStateId } = parseRoomName(documentName);
    // Looked up now, not when the write was put off: git may have renamed or removed the file since.
    const filePath = await this.resolveFilePath(yjsStateId);
    const state = filePath && (await this.yjsStateStore.load(projectId, yjsStateId));
    if (filePath && state) {
      const saved = new Y.Doc();
      try {
        Y.applyUpdate(saved, state);
        // The bytes it writes are remembered by the room's next store or load, not saved here: a room that
        // is loaded holds a newer state than this one, which must not be saved over it.
        const written = await this.writeUnlessFileMovedOn(documentName, { projectId, yjsStateId }, filePath, saved, true);
        if (written !== null) this.writtenFromSavedState.set(documentName, written);
      } finally {
        saved.destroy();
      }
    }
    this.held.delete(documentName);
  }

  /** Runs the writes of one room one after the other, so that an older text never lands last. */
  private async inOrder(documentName: string, write: () => Promise<void>): Promise<void> {
    const run = (this.writing.get(documentName) ?? Promise.resolve()).then(write);
    const settled = run.catch(() => undefined);
    this.writing.set(documentName, settled);
    try {
      await run;
    } finally {
      if (this.writing.get(documentName) === settled) this.writing.delete(documentName);
    }
  }

  /**
   * Writes the files of some rooms unless git is at work in them.
   *
   * @returns False when they have to wait for git.
   */
  private async unlessGitIsAtWork(projectId: ProjectId, rooms: readonly string[], write: () => Promise<void>): Promise<boolean> {
    let hasLooked = false;
    const lookAndWrite = async (): Promise<boolean> => {
      hasLooked = true;
      if (await this.gitIsAtWorkIn(projectId)) return false;
      await write();
      return true;
    };
    if (this.contentWrites === undefined) return lookAndWrite();
    try {
      return await this.contentWrites.during(projectId, lookAndWrite);
    } catch (error) {
      if (hasLooked) throw error;
      // A deleted project can not be told of a write, and there is nothing left to write.
      const gone = await Promise.all(rooms.map((room) => this.isGone(parseRoomName(room).yjsStateId)));
      if (gone.every(Boolean)) {
        for (const room of rooms) this.held.delete(room);
        return true;
      }
      // As below: that git can not be told is no reason to lose the text.
      logger.warn({ err: error, projectId: projectId.value }, 'Could not announce a write; saving the file');
      return lookAndWrite();
    }
  }

  private async gitIsAtWorkIn(projectId: ProjectId): Promise<boolean> {
    try {
      return (await this.gitActivity?.isChangingContent(projectId)) === true;
    } catch (error) {
      // Not knowing must not cost the file its text; whatever is wrong with the database stops git too.
      logger.warn({ err: error, projectId: projectId.value }, 'Could not see whether git is at work; saving the file');
      return false;
    }
  }

  private hold(documentName: string): void {
    this.held.add(documentName);
    this.retry ??= this.scheduleRetry();
  }

  private scheduleRetry(): NodeJS.Timeout {
    const timer = setTimeout(() => {
      this.writeWhatMayBeWritten()
        .catch((error: unknown) => logger.error({ err: error }, 'Could not write a file that waited for git; trying again'))
        .finally(() => {
          this.retry = this.held.size > 0 ? this.scheduleRetry() : undefined;
        });
    }, HELD_WRITE_RETRY_MS);
    timer.unref();
    return timer;
  }

  private async writeWhatMayBeWritten(): Promise<void> {
    const rooms = [...this.held];
    const projects = new Set(rooms.map((room) => parseRoomName(room).projectId.value));
    for (const projectId of projects) {
      const waiting = rooms.filter((room) => room.startsWith(`${projectId}/`));
      await this.unlessGitIsAtWork(ProjectId.create(projectId), waiting, () => this.writeHeld(projectId));
    }
  }
}
