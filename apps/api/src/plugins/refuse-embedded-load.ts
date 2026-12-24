import type { FastifyReply, FastifyRequest } from 'fastify';
import { allowedOriginOf } from './origin-check';

/** What a browser says a request is for when a script or a person made it, not an element of a page. */
const OWN_DESTINATIONS: ReadonlySet<string> = new Set(['empty', 'document']);

/**
 * Refuses what an image, frame, script element or blind `no-cors` fetch loads, on a route with a limit per address.
 * Any web page can make its visitors' browsers send those, so counting them would let it spend the allowance of
 * everyone behind the visitor's address. Give it as the route's own `onRequest`, which runs before the limit counts.
 * A request without the browser's `Sec-Fetch` headers passes and is counted.
 *
 * @param request - The arriving request.
 * @param reply - Fastify reply the refusal is sent on.
 * @returns The sent refusal, or nothing for a request to go on with.
 */
export async function refuseEmbeddedLoad(request: FastifyRequest, reply: FastifyReply): Promise<FastifyReply | undefined> {
  const { 'sec-fetch-dest': destination, 'sec-fetch-mode': mode } = request.headers;
  const embedded = typeof destination === 'string' && !OWN_DESTINATIONS.has(destination);
  if (!embedded && mode !== 'no-cors') return undefined;
  return reply
    .status(403)
    .header('cache-control', 'no-store')
    .send({ error: { code: 'EMBEDDED_LOAD', message: 'This address cannot be loaded as part of a page' } });
}

/**
 * Refuses, on a route only our own pages read, what `refuseEmbeddedLoad` refuses and also a `fetch` by a page of any
 * other origin, whose answer that page could not read but whose count would be spent. A request without an `Origin`
 * passes: a browser sends none when a page reads its own origin.
 *
 * @param request - The arriving request.
 * @param reply - Fastify reply the refusal is sent on.
 * @returns The sent refusal, or nothing for a request to go on with.
 */
export async function refuseForeignLoad(request: FastifyRequest, reply: FastifyReply): Promise<FastifyReply | undefined> {
  const { origin } = request.headers;
  if (origin === undefined) return refuseEmbeddedLoad(request, reply);
  const allowed = allowedOriginOf(request.server);
  if (allowed === null || origin === allowed) return refuseEmbeddedLoad(request, reply);
  return reply
    .status(403)
    .header('cache-control', 'no-store')
    .send({ error: { code: 'FORBIDDEN_ORIGIN', message: 'Request origin not permitted' } });
}
