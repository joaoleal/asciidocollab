/** @file Keeps an answer nobody reads from being held in memory. */
import type { IncomingMessage, ServerResponse } from 'node:http';

/** The slowest an answer may be read. */
export interface AnswerPace {
  /** Longest an answer waits for its client to read on, in ms, besides the time its size needs. */
  readonly stallMs: number;
  /** The time its size needs is worked out from this, in bytes a second. */
  readonly minBytesPerSecond: number;
}

/** What an answer is watched by. */
export interface AnswerWatch {
  /** The slowest it may be read. */
  readonly pace: AnswerPace;
  /**
   * Tells whether an answer with nothing waiting to be read may stay so.
   *
   * @returns True while work is under way for it, or when it only listens.
   */
  readonly mayBeQuiet: () => boolean;
  /** Told once when the answer is over, sent or not, or its connection gone. */
  readonly ended: () => void;
}

/** A person has as many bytes of answers in memory as they may; nothing more is read for them until they read those. */
export class AnswersFullError extends Error {
  /** Words what the assistant can do about it. */
  constructor() {
    super('Too many large answers are waiting to be read; read those first, then ask again.');
    this.name = 'AnswersFullError';
  }
}

/**
 * Closes the connection of a client that does not read what was written to it, and of one whose request
 * nothing is being done for any more, though its answer never ended. So no answer stays open for good.
 *
 * What was read is told by the bytes the socket took, not by a socket timeout: a client that keeps
 * sending would put that off for ever.
 *
 * @param request - The request answered.
 * @param response - Its answer.
 * @param watch - How long it may wait, and what is told at its end.
 */
export function watchAnswer(request: IncomingMessage, response: ServerResponse, watch: AnswerWatch): void {
  const { socket } = request;
  const { stallMs, minBytesPerSecond } = watch.pace;
  let taken = 0;
  let stuckSince: number | null = null;
  const look = (): void => {
    const waiting = response.writableLength;
    // An answer behind another on its connection has no socket yet: what that one's client reads is not of this.
    const takenNow = response.socket === null ? 0 : socket.bytesWritten - socket.writableLength;
    const stuck = waiting === 0 ? !watch.mayBeQuiet() : takenNow === taken;
    taken = takenNow;
    if (!stuck) stuckSince = null;
    else if (stuckSince === null) stuckSince = Date.now();
    else if (Date.now() - stuckSince > stallMs + (waiting / minBytesPerSecond) * 1000) socket.destroy();
  };
  const timer = setInterval(look, Math.max(Math.ceil(stallMs / 3), 1));
  timer.unref();
  let over = false;
  const end = (): void => {
    if (over) return;
    over = true;
    clearInterval(timer);
    response.off('close', end);
    socket.off('close', end);
    watch.ended();
  };
  response.once('close', end);
  // An answer behind another on its connection is told of no close when that ends first.
  socket.once('close', end);
  if (socket.destroyed) end();
}
