import type { ServerResponse } from 'node:http';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { flushFastifyHeadersToRaw } from './flush-fastify-headers';
import { recheckGate } from './recheck-gate';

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
   * from then on is held back until a check confirms the person, then delivered in order; it is dropped when
   * the stream ends, and a check that fails keeps it held. Does nothing for a stream opened without
   * `mayListen`.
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
    // Someone who left while they were being signed in is past telling: their `close` came before anybody listened.
    if (raw.destroyed) return reply;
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
    const write = (event: Event): void => {
      // An event still being prepared when the stream ended has nowhere to go.
      if (openStreams.has(raw) && !raw.writableEnded) raw.write(`data: ${JSON.stringify(event)}\n\n`);
    };
    // While a check is pending or has failed, nobody knows whether the person may still listen, so what is
    // published meanwhile waits for a check that confirms them.
    const gate =
      mayListen === undefined
        ? null
        : recheckGate<Event>({
            check: async () => {
              const allowed = await mayListen();
              if (!allowed) end();
              return allowed;
            },
            deliver: write,
            end,
            failed: (error, ending) => {
              request.log.warn({ err: error, ending }, "a browser event stream's re-check failed");
            },
          });
    const checkNow = (): void => {
      void gate?.recheck();
    };
    const unsubscribe = subscribe({
      send: (event) => {
        if (gate === null) write(event);
        else gate.send(event);
      },
      end,
      recheck: checkNow,
    });
    const keepalive = setInterval(() => {
      if (!raw.writableEnded) raw.write(': keepalive\n\n');
      checkNow();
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
