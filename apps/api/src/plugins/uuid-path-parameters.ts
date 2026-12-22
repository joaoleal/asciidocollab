import type { FastifyInstance, FastifyRequest, RouteOptions } from 'fastify';
import { UUID_V4 } from '../lib/uuid-v4';

/**
 * Path parameters that end in `Id` without naming a stored id. A PDF extension is addressed by its
 * catalogue name, and a webhook delivery URL is answered with the same refusal whatever it names, so
 * that a caller learns nothing from the status.
 */
const NOT_STORED_IDS: ReadonlySet<string> = new Set(['extensionId', 'webhookId']);

/** Matches the name of a path parameter that carries a stored id: `id`, `projectId`, `fileId`, …. */
const STORED_ID_NAME = /^(?:id|[a-z][\dA-Za-z]*Id)$/;

/**
 * Names the stored-id parameters in a route path.
 *
 * @param url - The route path, as registered.
 * @returns The parameter names that must hold a UUID v4.
 */
function storedIdParameters(url: string): string[] {
  const names = [...url.matchAll(/:([\dA-Za-z]+)/g)].map((match) => match[1] ?? '');
  return names.filter((name) => STORED_ID_NAME.test(name) && !NOT_STORED_IDS.has(name));
}

/**
 * The error a request with a malformed path id fails with. It carries a 400 status, which the browser
 * error handler reports as `VALIDATION_ERROR`, and Fastify's `validation` shape, which the agent
 * interface's handler reports as an `invalid_request` problem, so both say what Fastify's own parameter
 * validation would have said.
 *
 * @param name - The parameter that is not a UUID.
 * @returns The error to throw.
 */
function malformedId(name: string): Error {
  return Object.assign(new Error(`params/${name} must be a UUID`), {
    statusCode: 400,
    validationContext: 'params',
    validation: [{ instancePath: `/${name}`, keyword: 'pattern', message: 'must be a UUID', params: {} }],
  });
}

/**
 * Refuses, with a 400, a request whose path names a stored id that is not a UUID v4.
 *
 * Every handler turns its path ids into domain ids, whose factories throw `ValidationError` on anything
 * else; thrown from a handler, that reached the error handler as an unhandled 500. Mapping
 * `ValidationError` to 400 in the error handler would also turn a corrupt stored value into a client
 * error, so the rule lives where the parameters are read instead: every route whose path names a stored
 * id gains a last `preHandler` that checks them. Last, so that a caller who is not signed in still hears
 * 401 first, as the scope's own authentication hooks run before a route's `preHandler`.
 *
 * An `onRoute` hook sees only the routes registered after it, in its own instance and every child, so
 * this is called on the root before any route plugin.
 *
 * @param app - The root instance, before any route is registered.
 */
export function requireUuidPathParameters(app: FastifyInstance): void {
  app.addHook('onRoute', (route: RouteOptions) => {
    const ids = storedIdParameters(route.url);
    if (ids.length === 0) return;
    const checkIds = async (request: FastifyRequest): Promise<void> => {
      const parameters: unknown = request.params;
      for (const name of ids) {
        const value: unknown = typeof parameters === 'object' && parameters !== null ? Reflect.get(parameters, name) : undefined;
        if (typeof value !== 'string' || !UUID_V4.test(value)) throw malformedId(name);
      }
    };
    const existing = route.preHandler;
    route.preHandler = existing === undefined ? [checkIds] : [...(Array.isArray(existing) ? existing : [existing]), checkIds];
  });
}
