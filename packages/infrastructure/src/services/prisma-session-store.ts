import type { PrismaClient } from '@prisma/client';
import type { SessionStore } from '@fastify/session';
import { SessionEncryption } from './session-encryption';

/** The parts of a session the store reads. */
interface StorableSession {
  /** Cookie settings, of which only the expiry matters here. */
  cookie?: {
    /** When the session stops being valid. */
    expires?: Date | null;
  };
  /** The signed-in user, once there is one. */
  userId?: string;
  /**
   * Set by {@link PrismaSessionStore.get}: this session already had a row, and belonged to this user, or to
   * nobody when null. Never stored itself.
   */
  loadedOwner?: string | null;
}

/**
 * Prisma-backed session store for the fastify session plugin.
 *
 * Encrypts session data using AES-256-GCM before storing in the database.
 *
 * Every request writes its session back when it ends (rolling expiry), so a request that started before
 * the session was ended writes it after. A session that came out of the store is therefore only ever
 * updated, never created again, and neither is one this store already created for the same request.
 * Otherwise signing out, removing a user or taking away administrator rights would be undone by any slower
 * request of the same browser. The update also requires that the session still belongs to the user it was
 * read for, so that such a request never turns the session of somebody else back into its own.
 */
export class PrismaSessionStore implements SessionStore {
  /** Whom the row of a session belongs to since this store last wrote it, while a request holds the session. */
  private readonly owners = new WeakMap<object, string | null>();

  /** The sessions whose last write found no row to update: they were ended. */
  private readonly ended = new WeakSet<object>();

  /**
   * @param prisma - The Prisma client instance.
   * @param encryption - AES-256-GCM service that encrypts and decrypts stored session data.
   */
  constructor(
    private readonly prisma: PrismaClient,
    private readonly encryption: SessionEncryption,
  ) {}

  /**
   * Stores a session in the database. One that had a row already and has been ended since stays ended.
   *
   * @param sessionId - The session identifier.
   * @param session - The session data to store.
   * @param callback - Callback to invoke when done.
   */
  async set(sessionId: string, session: StorableSession, callback: (error?: unknown) => void): Promise<void> {
    try {
      const { loadedOwner, ...content } = session;
      const userId = session.userId || null;
      const writtenOwner = this.owners.get(session);
      const owner = writtenOwner === undefined ? loadedOwner : writtenOwner;
      const expiresAt = session.cookie?.expires ?? new Date(Date.now() + 86_400_000);

      const rawData = JSON.stringify(content);
      const encryptedData = this.encryption.encrypt(rawData);

      const data = {
        sid: sessionId,
        userId,
        data: encryptedData,
        expiresAt,
      };

      if (owner === undefined) {
        await this.prisma.session.upsert({ where: { sid: sessionId }, create: data, update: data });
        this.owners.set(session, userId);
      } else {
        const { count } = await this.prisma.session.updateMany({ where: { sid: sessionId, userId: owner }, data });
        if (count > 0) this.owners.set(session, userId);
        else this.ended.add(session);
      }
      callback();
    } catch (error) {
      callback(error);
    }
  }

  /**
   * Says whether a session that a request holds is stored, as far as that request knows.
   *
   * @param session - The session as it was passed to {@link set}.
   * @returns True when it was written and no write since found it ended.
   */
  isStored(session: object): boolean {
    return this.owners.has(session) && !this.ended.has(session);
  }

  /**
   * Retrieves a session from the database.
   *
   * @param sessionId - The session identifier.
   * @param callback - Callback to invoke with the session data.
   */
  async get(sessionId: string, callback: (error: unknown, result?: import('fastify').Session | null) => void): Promise<void> {
    try {
      const record = await this.prisma.session.findUnique({ where: { sid: sessionId } });
      if (!record) {
        callback(null, null);
        return;
      }
      if (record.expiresAt < new Date()) {
        await this.prisma.session.delete({ where: { sid: sessionId } }).catch(() => {});
        callback(null, null);
        return;
      }
      const rawData = typeof record.data === 'string' ? record.data : JSON.stringify(record.data);
      const decryptedData = this.encryption.decrypt(rawData);
      const session: import('fastify').Session = JSON.parse(decryptedData);
      // The session plugin copies this onto the session it later passes to `set`.
      const loaded: import('fastify').Session & StorableSession = Object.assign(session, { loadedOwner: record.userId });
      callback(null, loaded);
    } catch (error) {
      callback(error, null);
    }
  }

  /**
   * Destroys a session in the database.
   *
   * @param sessionId - The session identifier to destroy.
   * @param callback - Callback to invoke when done.
   */
  async destroy(sessionId: string, callback: (error?: unknown) => void): Promise<void> {
    try {
      await this.prisma.session.deleteMany({ where: { sid: sessionId } });
      callback();
    } catch (error) {
      callback(error);
    }
  }
}
