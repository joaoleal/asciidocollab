import type { ServerResponse } from 'node:http';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { flushFastifyHeadersToRaw } from './flush-fastify-headers';

const KEEPALIVE_INTERVAL_MS = 30_000;

/** Holds one browser's event stream open until the browser leaves or the server closes. */
export type ServeBrowserEventStream<Event> = (
  request: FastifyRequest,
  reply: FastifyReply,
  subscribe: (send: (event: Event) => void) => () => void,
) => Promise<FastifyReply>;

/**
 * Gives a route scope its browser event streams: server-sent events with a keepalive comment, released
 * when the browser leaves, and ended when the server closes. A stream never ends by itself, so without
 * that last part a shutdown would wait for every browser to leave.
 *
 * @param app - The scope whose routes serve streams.
 * @returns Serves one stream: given the request, its reply and how to subscribe, it resolves once the
 *   browser has left. `subscribe` receives the function that sends an event and returns its unsubscribe.
 */
export function browserEventStreams<Event>(app: FastifyInstance): ServeBrowserEventStream<Event> {
  const openStreams = new Set<ServerResponse>();
  app.addHook('preClose', async () => {
    for (const stream of openStreams) {
      stream.once('finish', () => stream.socket?.destroy());
      stream.end();
    }
  });

  return async (request, reply, subscribe) => {
    const { raw } = reply;
    raw.setHeader('Content-Type', 'text/event-stream');
    raw.setHeader('Cache-Control', 'no-cache');
    raw.setHeader('Connection', 'keep-alive');
    raw.setHeader('X-Accel-Buffering', 'no');
    flushFastifyHeadersToRaw(reply);
    raw.flushHeaders();
    openStreams.add(raw);

    const unsubscribe = subscribe((event) => {
      // An event still being prepared when the stream ended has nowhere to go.
      if (openStreams.has(raw) && !raw.writableEnded) raw.write(`data: ${JSON.stringify(event)}\n\n`);
    });
    const keepalive = setInterval(() => {
      raw.write(': keepalive\n\n');
    }, KEEPALIVE_INTERVAL_MS).unref();

    await new Promise<void>((resolve) => {
      request.raw.on('close', () => {
        clearInterval(keepalive);
        unsubscribe();
        openStreams.delete(raw);
        resolve();
      });
    });
    return reply;
  };
}
