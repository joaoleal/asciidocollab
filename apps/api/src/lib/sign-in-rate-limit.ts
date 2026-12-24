import type { FastifyInstance, FastifyRequest } from 'fastify';

/** What a route that checks a password passes to `@fastify/rate-limit`. */
export interface SignInRateLimit {
  /** Most attempts per window. */
  readonly max: number;
  /** The window, in milliseconds. */
  readonly timeWindow: number;
  /**
   * Told when an attempt is refused for the limit.
   *
   * @param request - The refused request.
   */
  readonly onExceeded?: (request: FastifyRequest) => void;
}

/**
 * Builds the rate limit of a route that checks a password, from the configured sign-in limit. Each route
 * counts its own attempts: the in-process store of `@fastify/rate-limit` keeps one counter per route.
 *
 * @param app - Carries the configuration.
 * @param onExceeded - What happens to a request refused for the limit, if anything.
 * @returns The route's rate-limit configuration.
 */
export function signInRateLimit(app: FastifyInstance, onExceeded?: (request: FastifyRequest) => void): SignInRateLimit {
  return {
    max: app.config.auth.login.rateLimitMax,
    timeWindow: app.config.auth.login.rateLimitWindow,
    ...(onExceeded === undefined ? {} : { onExceeded }),
  };
}
