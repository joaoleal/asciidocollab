/** @file Keeps an answer nobody reads from being held in memory. */
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Socket } from 'node:net';

/** The slowest an answer may be read. */
export interface AnswerPace {
  /** Longest an answer waits for its client to read on, in ms, besides the time its size needs. */
  readonly stallMs: number;
  /** The time its size needs is worked out from this, in bytes a second. */
  readonly minBytesPerSecond: number;
}

/** The answers open on each connection, in the order they go out: HTTP sends the next only once one has ended. */
const openOn = new WeakMap<Socket, AnswerWatch[]>();

/** What an answer is watched by. */
export interface AnswerWatch {
  /** The slowest it may be read. */
  readonly pace: AnswerPace;
  /** Whether it is a listening stream, which ends by itself only at its greatest age. */
  readonly listens: boolean;
  /**
   * Tells whether an answer with nothing waiting to be read may stay so.
   *
   * @returns True while work is under way for it, or when it only listens.
   */
  readonly mayBeQuiet: () => boolean;
  /** Told once when the answer is over, sent or not, or its connection gone. */
  readonly ended: () => void;
}

/** Largest answer passed on, in bytes, as the agent interface gives it and as it is sent. */
export const MAX_ANSWER_BYTES = 8 * 1_048_576;

/** An answer is larger than one is passed on. */
export class AnswerTooLargeError extends Error {
  /** Words what the assistant can do about it. */
  constructor() {
    super('The answer is too large to pass on, though it may count as read. Ask for less: a range of lines, or a narrower search.');
    this.name = 'AnswerTooLargeError';
  }
}

/** A read was not made, since too many answers wait for their client to read them. */
export class AnswersFullError extends Error {
  /** Words what the assistant can do about it. */
  constructor() {
    super('Not read: too many answers are still waiting to be read. Read those first, then try again.');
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
  const open = openOn.get(socket) ?? [];
  openOn.set(socket, open);
  open.push(watch);
  let taken = 0;
  let stuckSince: number | null = null;
  const look = (): void => {
    const waiting = response.writableLength;
    const takenNow = socket.bytesWritten - socket.writableLength;
    let stuck = takenNow === taken;
    if (waiting === 0) stuck = !watch.mayBeQuiet();
    // Behind another answer it has no socket yet. That one is watched itself, and ends, unless it only listens.
    else if (response.socket === null) stuck = open.slice(0, open.indexOf(watch)).some((before) => before.listens);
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
    open.splice(open.indexOf(watch), 1);
    response.off('close', end);
    socket.off('close', end);
    watch.ended();
  };
  response.once('close', end);
  // An answer behind another on its connection is told of no close when that ends first.
  socket.once('close', end);
  if (socket.destroyed) end();
}
