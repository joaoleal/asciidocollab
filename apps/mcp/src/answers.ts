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
  /** Told once when the answer is over, sent or not, or its connection gone. */
  readonly ended: () => void;
}

/**
 * Closes the connection of a client that does not read what was written to it. An answer with nothing
 * waiting to be read, such as a quiet listening stream or a call still under way, is left alone.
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
  let waitingSince: number | null = null;
  const look = (): void => {
    const waiting = response.writableLength;
    const takenNow = socket.bytesWritten - socket.writableLength;
    if (waiting === 0) {
      waitingSince = null;
      return;
    }
    if (waitingSince === null || takenNow > taken) {
      taken = takenNow;
      waitingSince = Date.now();
      return;
    }
    if (Date.now() - waitingSince > stallMs + (waiting / minBytesPerSecond) * 1000) socket.destroy();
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
  // The answer to a request sent behind another on one connection is told of no close when that ends first.
  socket.once('close', end);
}
