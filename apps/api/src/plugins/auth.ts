import fp from 'fastify-plugin';
import fastifyCookie from '@fastify/cookie';
import fastifySession from '@fastify/session';
import type { FastifyInstance, FastifyReply } from 'fastify';

const SESSION_COOKIE = 'sessionId';

function isValidSameSite(value: string): 'strict' | 'lax' | 'none' {
  if (value === 'strict' || value === 'lax' || value === 'none') {
    return value;
  }
  return 'strict';
}

/**
 * Leaves at most one session cookie in an answer: the last one written, and none for a session that ended.
 *
 * The session plugin writes the cookie of the request back into every answer, and removes one it does not
 * know. Signing in replaces the cookie, so an answer to a request that started or arrived with the old one
 * would otherwise sign the browser out again.
 */
function settleSessionCookie(reply: FastifyReply, isStored: boolean): void {
  const header = reply.getHeader('set-cookie');
  if (header === undefined) return;
  const cookies = (Array.isArray(header) ? header : [header]).map(String);
  const ofSession = cookies.filter((cookie) => cookie.startsWith(`${SESSION_COOKIE}=`));
  const kept = cookies.filter((cookie) => !ofSession.includes(cookie));
  if (isStored) kept.push(...ofSession.slice(-1));
  reply.removeHeader('set-cookie');
  // One header per cookie: Fastify adds to a `set-cookie` that is there already.
  for (const cookie of kept) reply.header('set-cookie', cookie);
}

async function authPlugin(app: FastifyInstance): Promise<void> {
  await app.register(fastifyCookie);

  const store = app.services?.prismaSessionStore;

  const sessionSecret = app.config.auth.session.secret;
  if (!sessionSecret) {
    throw new Error(
      'ASCIIDOCOLLAB_AUTH_SESSION_SECRET must be set via environment variable.',
    );
  }

  await app.register(fastifySession, {
    store,
    cookieName: SESSION_COOKIE,
    secret: sessionSecret,
    cookie: {
      secure: app.config.auth.session.secure,
      maxAge: app.config.auth.session.maxAge,
      httpOnly: app.config.auth.session.cookie.httpOnly,
      sameSite: isValidSameSite(app.config.auth.session.cookie.sameSite),
    },
    saveUninitialized: app.config.auth.session.cookie.saveUninitialized,
    rolling: app.config.auth.session.cookie.rolling,
  });

  if (store) {
    // After the session plugin's own hook, which stores the session and writes the cookie. A request that
    // ended its session itself, as signing out does, has none left and decides about the cookie itself.
    app.addHook('onSend', async (request, reply) => {
      if (request.session) settleSessionCookie(reply, store.isStored(request.session));
    });
  }
}

export const authPluginWrapped = fp(authPlugin, {
  name: 'auth-plugin',
});
