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
import { rememberedLineEnding, seedFromFile, settleLineEndings } from '../line-endings.js';
import { parseRoomName } from '../server.js';
import type { LineBreakCorrections } from '../line-break-corrections.js';
import { isPresenceRoom } from '@asciidocollab/shared';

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

const logger = pino();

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
 */
export class PersistenceExtension implements HeldWritebacks, FileTexts {
  private readonly held = new Set<string>();
  private readonly writing = new Map<string, Promise<void>>();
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
   * @param lineBreakCorrections - Keeps a copy of a document saved with Windows line breaks, and corrects
   *   what editors did wrong in it, before it settles them; left out, they are only settled.
   */
  constructor(
    private readonly yjsStateStore: YjsStateStore,
    private readonly projectFileStore: ProjectFileStore,
    private readonly documentRepo: DocumentRepository,
    private readonly fileNodeRepo: FileNodeRepository,
    private readonly gitActivity?: GitContentChangeMonitor,
    private readonly contentWrites?: ProjectContentWrites,
    private readonly lineBreakCorrections?: Pick<LineBreakCorrections, 'settle'>,
  ) {}

  private async resolveFilePath(yjsStateId: YjsStateId): Promise<FilePath | null> {
    const document = await this.documentRepo.findByYjsStateId(yjsStateId);
    if (!document) return null;
    const fileNode = await this.fileNodeRepo.findById(document.fileNodeId);
    return fileNode?.path ?? null;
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
      const settled = this.lineBreakCorrections
        ? await this.lineBreakCorrections.settle(projectId, yjsStateId, document)
        : settleLineEndings(document);
      if (settled) await this.saveState(projectId, yjsStateId, document);
      return;
    }

    const filePath = await this.resolveFilePath(yjsStateId);
    if (!filePath) return;

    const content = await this.projectFileStore.read(projectId, filePath);
    if (!content) return;

    seedFromFile(document, content.toString('utf8'));
    await this.saveState(projectId, yjsStateId, document);
  }

  private async saveState(projectId: ProjectId, yjsStateId: YjsStateId, document: Y.Doc): Promise<void> {
    await this.yjsStateStore.save(projectId, yjsStateId, Buffer.from(Y.encodeStateAsUpdate(document)));
  }

  /** The document's text as it goes into the file at that path, or went into one that is gone. */
  private async textFor(projectId: ProjectId, filePath: FilePath | null, document: Y.Doc): Promise<string> {
    const inFile = filePath && (await this.projectFileStore.read(projectId, filePath));
    const text = document.getText('codemirror').toString();
    return restoreLineEndings(text, inFile?.toString('utf8') ?? '', rememberedLineEnding(document));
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
      await this.saveState(projectId, yjsStateId, document);

      const isWritten = await this.unlessGitIsAtWork(projectId, async () => {
        this.held.delete(documentName);
        const content = Buffer.from(await this.textFor(projectId, filePath, document), 'utf8');
        await this.projectFileStore.write(projectId, filePath, content);
      });
      if (!isWritten) this.hold(documentName);
    });
  }

  /** Stops looking after waiting files. Their text is safe in the saved live state. */
  async onDestroy(): Promise<void> {
    clearTimeout(this.retry);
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
      Y.applyUpdate(saved, state);
      const text = await this.textFor(projectId, filePath, saved).finally(() => saved.destroy());
      await this.projectFileStore.write(projectId, filePath, Buffer.from(text, 'utf8'));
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

  /** Writes files unless git is at work in them. Returns whether it did. */
  private async unlessGitIsAtWork(projectId: ProjectId, write: () => Promise<void>): Promise<boolean> {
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
    const projects = new Set([...this.held].map((room) => parseRoomName(room).projectId.value));
    for (const projectId of projects) {
      await this.unlessGitIsAtWork(ProjectId.create(projectId), () => this.writeHeld(projectId));
    }
  }
}
