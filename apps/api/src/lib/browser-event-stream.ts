import type { ServerResponse } from 'node:http';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { flushFastifyHeadersToRaw } from './flush-fastify-headers';
import { recheckGuard } from './recheck-guard';

const KEEPALIVE_INTERVAL_MS = 30_000;

/** One browser's open event stream, as its route sees it. */
export interface BrowserEventStream<Event> {
  /**
   * Sends one event; does nothing once the stream has ended.
   *
   * @param event - The payload, sent as JSON.
   */
  send(event: Event): void;
  /** Ends the response; a browser connects again by itself and is then answered afresh. */
  end(): void;
  /**
   * Asks again whether the person may listen, at once, and ends the stream when not. Every event sent
   * until the answer comes is held back, then delivered in order, or dropped when the stream ends. Does
   * nothing for a stream opened without `mayListen`.
   */
  recheck(): void;
}

/** How long a browser's stream may last. */
export interface BrowserEventStreamOptions {
  /** Longest the stream stays open, in milliseconds; omitted, it has no end of its own. */
  readonly maxAgeMs?: number;
  /** Whether the person may still listen, asked with every keepalive; omitted, it is never asked. */
  readonly mayListen?: () => Promise<boolean>;
}

/** Holds one browser's event stream open until the browser leaves, the stream ends or the server closes. */
export type ServeBrowserEventStream<Event> = (
  request: FastifyRequest,
  reply: FastifyReply,
  subscribe: (stream: BrowserEventStream<Event>) => () => void,
  options?: BrowserEventStreamOptions,
) => Promise<FastifyReply>;

/**
 * Gives a route scope its browser event streams: server-sent events with a keepalive comment, released
 * when the browser leaves, and ended when the server closes, when the person may no longer listen or at
 * the stream's age limit. Without the server's part a shutdown would wait for every browser to leave.
 *
 * @param app - The scope whose routes serve streams.
 * @returns Serves one stream: given the request, its reply and how to subscribe, it resolves once the
 *   stream is over. `subscribe` receives the stream and returns its unsubscribe.
 */
export function browserEventStreams<Event>(app: FastifyInstance): ServeBrowserEventStream<Event> {
  const openStreams = new Set<ServerResponse>();
  app.addHook('preClose', async () => {
    for (const stream of openStreams) {
      stream.once('finish', () => stream.socket?.destroy());
      stream.end();
    }
  });

  return async (request, reply, subscribe, options = {}) => {
    const { raw } = reply;
    raw.setHeader('Content-Type', 'text/event-stream');
    raw.setHeader('Cache-Control', 'no-cache');
    raw.setHeader('Connection', 'keep-alive');
    raw.setHeader('X-Accel-Buffering', 'no');
    flushFastifyHeadersToRaw(reply);
    raw.flushHeaders();
    openStreams.add(raw);

    const end = (): void => {
      if (openStreams.has(raw) && !raw.writableEnded) raw.end();
    };
    const { mayListen, maxAgeMs } = options;
    const recheck =
      mayListen === undefined
        ? () => undefined
        : recheckGuard({
            check: async () => {
              if (!(await mayListen())) end();
            },
            failed: (error, givingUp) => {
              request.log.warn({ err: error, givingUp }, "a browser event stream's re-check failed");
              if (givingUp) end();
            },
          });
    const write = (event: Event): void => {
      // An event still being prepared when the stream ended has nowhere to go.
      if (openStreams.has(raw) && !raw.writableEnded) raw.write(`data: ${JSON.stringify(event)}\n\n`);
    };
    // While a check runs, nobody knows whether the person may still listen, so what is published meanwhile
    // waits for the answer. Checks run one after another: one asked for during another still asks afresh.
    let checking = 0;
    let checks = Promise.resolve();
    let held: Event[] = [];
    const checkNow = (): Promise<void> => {
      checking += 1;
      checks = checks.then(recheck).finally(() => {
        checking -= 1;
        if (checking > 0) return;
        const released = held;
        held = [];
        for (const event of released) write(event);
      });
      return checks;
    };
    const unsubscribe = subscribe({
      send: (event) => {
        if (checking > 0) held.push(event);
        else write(event);
      },
      end,
      recheck: () => void checkNow(),
    });
    const keepalive = setInterval(() => {
      if (!raw.writableEnded) raw.write(': keepalive\n\n');
      void checkNow();
    }, KEEPALIVE_INTERVAL_MS).unref();
    const expiry = maxAgeMs === undefined ? undefined : setTimeout(end, maxAgeMs).unref();

    await new Promise<void>((resolve) => {
      const release = (): void => {
        if (!openStreams.delete(raw)) return;
        clearInterval(keepalive);
        clearTimeout(expiry);
        unsubscribe();
        resolve();
      };
      request.raw.on('close', release);
      raw.on('close', release);
    });
    return reply;
  };
}
