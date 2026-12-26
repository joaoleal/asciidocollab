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
import { DatabaseContentionError } from '@asciidocollab/infrastructure';
import type { FileTexts, HeldWritebacks } from '../apply-edits.js';
import { SAVED_BY_CALLER, fileMovedOn, knowsItsFile, rememberFileBytes, syncedText } from '../file-digest.js';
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

/**
 * How long a file its document knows but that is not there is waited for, in ms, before it is made anew. A
 * rename the database did not save after all has its files put back within three seconds.
 */
const MISSING_FILE_WAIT_MS = 5000;

/**
 * How long a write waits for a rename of its file, in ms, before the file waits and is tried again later. The
 * API gives this server five seconds to answer a change it makes, and the answer comes after the write.
 */
const WRITE_WAIT_MS = 2000;

/** How long a write of a file that waits already waits for the rename, in ms: it was given its time, and is tried again soon. */
const NEXT_WRITE_WAIT_MS = 250;

/** Why a save fails whose document or file was deleted. */
const SAVED_DOCUMENT_GONE = 'The saved document has no file';

const logger = pino();

/** A room and the document behind it. */
interface Room {
  /** What its file waited for until now. */
  waitedFor?: WaitsFor | undefined;
  documentName: string;
  projectId: ProjectId;
  yjsStateId: YjsStateId;
  /** Where its file was when that was last looked up. */
  lastPath?: FilePath;
}

/** What a file waits for: git, whose changes it then goes over, or the database, which has not kept it in its place. */
type WaitsFor = 'git' | 'database';

/** A write whose file could not be kept in its place, or not for sure: it is made again later. */
class NotKeptInPlace extends Error {}

/** What a write may have left on disk of a document that was deleted. */
interface LeftBehind {
  projectId: ProjectId;
  yjsStateId: YjsStateId;
  /** Whether it wrote the state. */
  isState?: true;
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
 * A file can be renamed or moved while its text is being written. So every write asks the database to keep
 * the file in its place and only then learns its path (`whileInPlace`); the bytes a document remembers are
 * those of a write the database confirmed. When it does not answer, the file is written where it was a moment
 * ago, and once more when the database is back. During a long rename the file waits, and so does one that is
 * not where the database has it: it may be on its way back from a rename that failed.
 *
 * A file or project can be deleted while its text is being written. The deletion removes the records first
 * and what is on disk after, so every write looks at the records once it is made. When they are gone it
 * counts as not made, and what it left is removed a while later, if the records are still gone then. Only
 * records that are truly gone count: a database that does not answer never costs anyone their text.
 */
export class PersistenceExtension implements HeldWritebacks, FileTexts {
  private readonly held = new Map<string, WaitsFor>();
  private readonly writing = new Map<string, Promise<void>>();
  /** The file a document being loaded has to take in, as the load found it. */
  private readonly movedOn = new WeakMap<Y.Doc, Buffer>();
  /** What a waiting write put into a room's file from its saved state, for the room to remember next. */
  private readonly writtenFromSavedState = new Map<string, Buffer>();
  /** Bytes a write put into a room's file, or into one at its old path, without the database confirming its place. */
  private readonly unconfirmed = new Map<string, Buffer>();
  /** Since when a room's file is not where the database has it, in ms since the epoch. */
  private readonly missingSince = new Map<string, number>();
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

  /** Runs work on a document's file while nothing can move it; null, without running it, when the document is gone. */
  private async inPlace<T>(yjsStateId: YjsStateId, work: (filePath: FilePath) => Promise<T>, waitMs?: number): Promise<T | null> {
    const document = await this.documentRepo.findByYjsStateId(yjsStateId);
    const done = document && (await this.fileNodeRepo.whileInPlace(document.fileNodeId, work, waitMs));
    return done && done.value;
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
   * a write that failed is no failure: its folder may have gone with the document. What a failed write left at
   * a path that is not the document's any more is removed later too.
   *
   * @returns False when the document is gone.
   */
  private async writeUnlessGone(written: LeftBehind, write: () => Promise<void>): Promise<boolean> {
    const failure = await write().then(
      () => null,
      (error: unknown) => ({ error }),
    );
    const isGone = await this.isGone(written.yjsStateId);
    const mayHaveLeft = isGone === false ? failure && written.file : written.isState || written.file;
    if (mayHaveLeft) this.lookAgainLater(written, LOOKS);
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
   * Removes what a write left of a document that has no record now, or has another path: its state in the
   * first case, its file unless the path or the bytes are another's by now, and the folders around it that are
   * empty. Nothing else goes, also when the project is deleted: it may be about to be rebuilt, and every late
   * write removes its own part. A document that is still there is kept in its place meanwhile, as it could come
   * back to that path.
   */
  private async removeIfGone(left: LeftBehind): Promise<void> {
    const { projectId, yjsStateId, file } = left;
    const isDocumentGone = (await this.resolveFilePath(yjsStateId)) === null;
    if (isDocumentGone) await this.yjsStateStore.delete(projectId, yjsStateId);
    let recorded = await this.recordedPaths(projectId);
    if (!isDocumentGone && (!file || recorded.has(file.path.value))) return;
    if (file && !recorded.has(file.path.value)) {
      const remove = async (current?: FilePath): Promise<true> => {
        const inFile = current?.value === file.path.value ? null : await this.projectFileStore.read(projectId, file.path);
        if (inFile?.equals(file.content)) await this.projectFileStore.remove(projectId, file.path);
        return true;
      };
      const isLookedAt = await (isDocumentGone ? remove() : this.inPlace(yjsStateId, remove));
      // Deleted in this very moment.
      if (!isLookedAt) return this.removeIfGone(left);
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
    logger.info({ projectId: projectId.value, yjsStateId: yjsStateId.value }, 'Removed what a write left of a document that is deleted or elsewhere');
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

    // In its place: during a rename nothing is at the path yet or any more, and an empty document would go over the file.
    const content = await this.inPlace(yjsStateId, (filePath) => this.projectFileStore.read(projectId, filePath));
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
    return this.writeUnlessGone({ projectId, yjsStateId, isState: true }, () =>
      this.yjsStateStore.save(projectId, yjsStateId, Buffer.from(Y.encodeStateAsUpdate(document))),
    );
  }

  /**
   * Writes a document's file while nothing can move it.
   *
   * @param room - Whose document it is, where its file was a moment ago, and what the file waited for: git may have
   *   removed it. While the database does not answer, the
   *   file is written there, so that it has the text whatever comes, and written again later.
   * @param document - Its document, live or as it was saved.
   * @param contentFor - Decides what goes into the file from what it holds; null keeps it as it is.
   * @returns The bytes the file holds from the document, or null when it was kept as it is; undefined when the document is gone.
   * @throws {NotKeptInPlace} When the database did not keep the file in its place or did not confirm it, or the file
   *   is not there and may come back.
   * @throws {Error} When the file could not be read or written.
   */
  private async writeInPlace(
    { documentName, projectId, yjsStateId, lastPath, waitedFor }: Room,
    document: Y.Doc,
    contentFor: (inFile: Buffer | null, filePath: FilePath) => Buffer | null,
  ): Promise<Buffer | null | undefined> {
    const missingSince = this.missingSince.get(documentName);
    const mayBeOnItsWay = waitedFor !== 'git' && knowsItsFile(document) && Date.now() - (missingSince ?? Date.now()) < MISSING_FILE_WAIT_MS;
    const left: LeftBehind = { projectId, yjsStateId };
    let isDiskFailure = false;
    let outcome: { content: Buffer | null } | 'not there' | undefined;
    const write = async (filePath: FilePath): Promise<void> => {
      const inFile = await this.projectFileStore.read(projectId, filePath);
      if (inFile === null && mayBeOnItsWay) {
        outcome = 'not there';
        return;
      }
      const unconfirmed = this.unconfirmed.get(documentName);
      if (unconfirmed && inFile?.equals(unconfirmed)) rememberFileBytes(document, inFile, SAVED_BY_CALLER);
      const content = contentFor(inFile, filePath);
      if (content !== null && !inFile?.equals(content)) {
        left.file = { path: filePath, content };
        await this.projectFileStore.write(projectId, filePath, content);
      }
      outcome = { content };
    };
    const isThere = await this.writeUnlessGone(left, async () => {
      try {
        const tryToWrite = (filePath: FilePath) =>
          write(filePath).catch((error: unknown) => {
            isDiskFailure = true;
            throw error;
          });
        const waitMs = waitedFor === 'database' && !this.isStopped ? NEXT_WRITE_WAIT_MS : WRITE_WAIT_MS;
        await this.inPlace(yjsStateId, tryToWrite, waitMs);
      } catch (error) {
        if (isDiskFailure) throw error;
        // A database that is there but busy says the file may be on its way elsewhere.
        if (outcome === undefined && lastPath && !(error instanceof DatabaseContentionError)) await write(lastPath);
        if (left.file) this.unconfirmed.set(documentName, left.file.content);
        throw new NotKeptInPlace('The database did not keep a file in its place', { cause: error });
      }
    });
    if (outcome === 'not there' && isThere) {
      this.missingSince.set(documentName, missingSince ?? Date.now());
      throw new NotKeptInPlace('A file is not where the database has it, and may be on its way back');
    }
    this.missingSince.delete(documentName);
    this.unconfirmed.delete(documentName);
    return isThere && outcome !== 'not there' ? outcome?.content : undefined;
  }

  /**
   * Makes a write of a file, or has the file wait when the database did not keep it in its place.
   *
   * @param documentName - The room.
   * @param waitedForGit - Whether the write waited for git before.
   * @param write - Tries it now.
   * @returns What it returns; null when the file waits.
   */
  private async orHaveItWait<T>(documentName: string, waitedForGit: boolean, write: () => Promise<T>): Promise<T | null> {
    try {
      return await write();
    } catch (error) {
      if (!(error instanceof NotKeptInPlace)) throw error;
      logger.warn({ err: error.cause, documentName }, `${error.message}; the file waits`);
      this.hold(documentName, waitedForGit ? 'git' : 'database');
      return null;
    }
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
   * The bytes a document as it was saved puts into its file, unless the file was saved some other way since
   * the document last took it or wrote it. Then the file is kept and the refusal logged: the document's text
   * stays in its saved state, and the next write-back or load of its room takes the file in.
   * A write that waited for git is git's own: git changed the file in the meantime, and its landing brings
   * that into the document.
   *
   * @returns Those bytes, or null when the file is to be kept.
   */
  private contentUnlessMovedOn(
    { documentName, projectId }: Room,
    document: Y.Doc,
    waitedForGit: boolean,
    inFile: Buffer | null,
    filePath: FilePath,
  ): Buffer | null {
    if (!waitedForGit && fileMovedOn(document, inFile)) {
      logger.error(
        { documentName, projectId: projectId.value, path: filePath.value },
        'The file changed since this document last took it or wrote it; keeping the file and not writing the document over it',
      );
      return null;
    }
    return Buffer.from(this.textOver(inFile, document), 'utf8');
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
    const lastPath = await this.resolveFilePath(yjsStateId);
    if (!lastPath) return;
    const room = { documentName, projectId, yjsStateId, lastPath };

    await this.inOrder(documentName, async () => {
      if (!(await this.saveState(projectId, yjsStateId, document))) return;

      let remembersOtherBytes = false;
      const isWritten = await this.unlessGitIsAtWork(projectId, [documentName], async () => {
        const waitedFor = this.stopWaiting(documentName);
        const waitedForGit = waitedFor === 'git';
        // Saved again after a write nobody confirmed, too: this one may have the document remember its bytes.
        remembersOtherBytes = this.rememberWriteFromSavedState(documentName, document) || this.unconfirmed.has(documentName);
        const written = await this.orHaveItWait(documentName, waitedForGit, () =>
          this.writeInPlace({ ...room, waitedFor }, document, (inFile) => {
            if (!waitedForGit && inFile !== null && fileMovedOn(document, inFile)) {
              this.logTakeIn(documentName, takeInFile(document, inFile, SAVED_BY_CALLER), 'its room was loaded');
              remembersOtherBytes = true;
            }
            return Buffer.from(this.textOver(inFile, document), 'utf8');
          }),
        );
        if (written && rememberFileBytes(document, written, SAVED_BY_CALLER)) remembersOtherBytes = true;
      });
      if (!isWritten) this.hold(documentName, 'git');
      if (remembersOtherBytes) await this.saveState(projectId, yjsStateId, document);
    });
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
    const lastPath = await this.resolveFilePath(yjsStateId);
    if (!lastPath) throw new Error(SAVED_DOCUMENT_GONE);
    await this.inOrder(documentName, async () => {
      const isWritten = await this.unlessGitIsAtWork(projectId, [documentName], async () => {
        const waitedFor = this.stopWaiting(documentName);
        const waitedForGit = waitedFor === 'git';
        const written = await this.orHaveItWait(documentName, waitedForGit, () =>
          this.writeInPlace({ documentName, projectId, yjsStateId, lastPath, waitedFor }, document, () => bytes),
        );
        if (written === undefined) throw new Error(SAVED_DOCUMENT_GONE);
        if (written === null) return;
        // The file holds these bytes now, so those an earlier waiting write left to remember are out of date.
        this.writtenFromSavedState.delete(documentName);
        rememberFileBytes(document, bytes, SAVED_BY_CALLER);
      });
      if (!isWritten) this.hold(documentName, 'git');
      if (!(await this.saveState(projectId, yjsStateId, document))) throw new Error(SAVED_DOCUMENT_GONE);
    });
  }

  /**
   * Stops looking after waiting files. They are tried once more, unless git is at work: their documents would
   * not know after a restart that the files lack text. What still waits is safe in the saved live state. What a
   * deleted file left behind stays then: removing it early could take a new file's bytes.
   */
  async onDestroy(): Promise<void> {
    this.isStopped = true;
    clearTimeout(this.retry);
    for (const look of this.looks) clearTimeout(look);
    this.looks.clear();
    if (this.held.size > 0) await this.writeWhatMayBeWritten();
  }

  /**
   * Whether a room's file lags behind its document because git is at work or the database did not keep the file
   * in its place.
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
    const rooms = [...this.held.keys()].filter((room) =>
      documentName === undefined ? room.startsWith(`${projectId}/`) : room === documentName,
    );
    await this.writeRooms(rooms);
  }

  /**
   * Writes the files now that wait, unless git is at work. One that waited for git first may wait for the database since.
   *
   * @param projectId - The project they belong to.
   * @throws {Error} If a file could not be written; it goes on waiting.
   */
  async writeWaiting(projectId: string): Promise<void> {
    const rooms = [...this.held.keys()].filter((room) => room.startsWith(`${projectId}/`));
    if (rooms.length > 0) await this.unlessGitIsAtWork(ProjectId.create(projectId), rooms, () => this.writeRooms(rooms));
  }

  private async writeRooms(rooms: readonly string[]): Promise<void> {
    // To the last one, as git may start once this is over, and not while a room is still being written.
    const written = await Promise.allSettled(rooms.map((room) => this.inOrder(room, () => this.writeFromSavedState(room))));
    const failure = written.find((outcome) => outcome.status === 'rejected');
    if (failure) throw failure.reason;
  }

  private async writeFromSavedState(documentName: string): Promise<void> {
    const { projectId, yjsStateId } = parseRoomName(documentName);
    const waitedFor = this.held.get(documentName);
    const room = { documentName, projectId, yjsStateId, waitedFor };
    const waitedForGit = waitedFor === 'git';
    const state = await this.yjsStateStore.load(projectId, yjsStateId);
    if (state) {
      const saved = new Y.Doc();
      try {
        Y.applyUpdate(saved, state);
        // The bytes it writes are remembered by the room's next store or load, not saved here: a room that
        // is loaded holds a newer state than this one, which must not be saved over it.
        const written = await this.writeInPlace(room, saved, (inFile, filePath) =>
          this.contentUnlessMovedOn(room, saved, waitedForGit, inFile, filePath),
        );
        if (written) this.writtenFromSavedState.set(documentName, written);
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

  /** Ends the wait of a room's file, and says what it waited for. */
  private stopWaiting(documentName: string): WaitsFor | undefined {
    const waitedFor = this.held.get(documentName);
    this.held.delete(documentName);
    return waitedFor;
  }

  private hold(documentName: string, waitsFor: WaitsFor): void {
    this.held.set(documentName, waitsFor);
    if (!this.isStopped) this.retry ??= this.scheduleRetry();
  }

  private scheduleRetry(): NodeJS.Timeout {
    const timer = setTimeout(() => {
      this.writeWhatMayBeWritten()
        .catch((error: unknown) => logger.error({ err: error }, 'Could not write a file that waited; trying again'))
        .finally(() => {
          this.retry = this.held.size > 0 && !this.isStopped ? this.scheduleRetry() : undefined;
        });
    }, HELD_WRITE_RETRY_MS);
    timer.unref();
    return timer;
  }

  private async writeWhatMayBeWritten(): Promise<void> {
    const rooms = [...this.held.keys()];
    const projects = new Set(rooms.map((room) => parseRoomName(room).projectId.value));
    // One project's trouble, or its long rename, is no reason for the files of another to wait.
    await Promise.all(
      [...projects].map(async (projectId) => {
        const waiting = rooms.filter((room) => room.startsWith(`${projectId}/`));
        try {
          await this.unlessGitIsAtWork(ProjectId.create(projectId), waiting, () => this.writeHeld(projectId));
        } catch (error) {
          logger.error({ err: error, projectId }, 'Could not write a file that waited; trying again');
        }
      }),
    );
  }
}
