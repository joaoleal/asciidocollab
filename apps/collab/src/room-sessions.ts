import { setImmediate } from 'node:timers/promises';
import type { Hocuspocus } from '@hocuspocus/server';

/**
 * Orders the writes of a room's session row, so that a close never removes the row a newer client
 * relies on.
 *
 * A row is shared by everyone in the room, and the two writes race: a client can arrive between the
 * check "is anyone left?" and the delete. Both therefore run one after the other per room, and a
 * close looks again, as its last step before the delete, for anyone who is in the room or on the way
 * in.
 */
export class RoomSessions {
  private readonly queues = new Map<string, Promise<unknown>>();
  private readonly opening = new Map<string, number>();

  /**
   * @param rooms - The live and the loading rooms of the running server.
   */
  constructor(private readonly rooms: () => Pick<Hocuspocus, 'documents' | 'loadingDocuments'>) {}

  /**
   * Writes the session row of a room once every earlier write for it has finished.
   *
   * @param room - Name of the room.
   * @param write - Writes the row.
   * @returns What `write` returned.
   */
  async open<T>(room: string, write: () => Promise<T>): Promise<T> {
    this.opening.set(room, (this.opening.get(room) ?? 0) + 1);
    try {
      return await this.enqueue(room, write);
    } finally {
      const left = (this.opening.get(room) ?? 1) - 1;
      if (left === 0) this.opening.delete(room);
      else this.opening.set(room, left);
    }
  }

  /**
   * Removes the session row of a room, unless someone is in it or on the way in.
   *
   * @param room - Name of the room.
   * @param remove - Removes the row.
   */
  async closeIfEmpty(room: string, remove: () => Promise<void>): Promise<void> {
    await this.enqueue(room, async () => {
      // Between its session row and the load of its document, and again between the load and joining
      // the room, a client shows up nowhere. Neither step waits for I/O, so one turn later it does.
      await setImmediate();
      if (!this.isInUse(room)) await remove();
    });
  }

  private isInUse(room: string): boolean {
    const { documents, loadingDocuments } = this.rooms();
    // Connections only: a direct connection (an edit the API applies) opens no session and closes none.
    const connected = documents.get(room)?.getConnections().length ?? 0;
    return connected > 0 || loadingDocuments.has(room) || this.opening.has(room);
  }

  private enqueue<T>(room: string, task: () => Promise<T>): Promise<T> {
    const result = (this.queues.get(room) ?? Promise.resolve()).then(task);
    const settled = result.then(() => {}, () => {});
    this.queues.set(room, settled);
    void settled.then(() => {
      if (this.queues.get(room) === settled) this.queues.delete(room);
    });
    return result;
  }
}
