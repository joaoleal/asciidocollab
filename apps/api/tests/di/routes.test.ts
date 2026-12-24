import { buildServer, registerAllRoutes } from '../../src/index';
import { setupTestEnvironment } from '../helpers/test-environment';

/**
 * A route module that is written but never registered answers 404 in production
 * while every one of its own unit tests passes, so the composition root's route
 * table is pinned here for the endpoints this feature adds.
 */
describe('route registration', () => {
  beforeAll(() => {
    setupTestEnvironment();
  });

  it('serves the project clone endpoint', async () => {
    const app = await buildServer();
    await registerAllRoutes(app);
    await app.ready();

    expect(app.hasRoute({ method: 'POST', url: '/api/projects/:projectId/clone' })).toBe(true);

    await app.close();
  });

  it('serves the remote branch lookup behind authentication', async () => {
    const app = await buildServer();
    await registerAllRoutes(app);
    await app.ready();

    expect(app.hasRoute({ method: 'POST', url: '/api/git/remote-branches' })).toBe(true);
    const response = await app.inject({
      method: 'POST',
      url: '/api/git/remote-branches',
      payload: { provider: 'github', remoteUrl: 'https://github.com/acme/handbook.git', token: 'not-a-real-token' },
    });
    expect(response.statusCode).toBe(401);

    await app.close();
  });

  /**
   * The guided-OAuth callback arrives as a cross-site top-level navigation from the provider, which
   * a `SameSite=Strict` session cookie is withheld from. Registered under `requireAuth` it therefore
   * answered a raw 401 for every real user, no matter how correct the handler was — and the handler's
   * own unit tests could not see it, because they register the route directly. Only the composition
   * root's scoping decides this, so it is pinned here: a cookie-less request must reach the handler.
   */
  it('serves the guided OAuth callback without a session cookie', async () => {
    const app = await buildServer();
    await registerAllRoutes(app);
    await app.ready();

    const response = await app.inject({
      method: 'GET',
      url: '/api/git/oauth/github/callback?code=an-authorization-code&state=not-a-real-state',
    });

    // An unreadable state still bounces to the generic failure page — a 302 the handler itself
    // produced. What must never come back is the 401 `requireAuth` would have sent instead.
    expect(response.statusCode).toBe(302);
    expect(response.headers.location).toContain('gitOAuthError=1');

    await app.close();
  });

  /**
   * A provider delivers webhooks without any session, so the delivery endpoint must sit outside
   * `requireAuth` exactly like the OAuth callback — behind it, every delivery would be a 401 and the
   * repository would silently fall back to polling forever.
   */
  it('serves provider webhook deliveries without a session cookie', async () => {
    const app = await buildServer();
    await registerAllRoutes(app);
    await app.ready();

    expect(app.hasRoute({ method: 'POST', url: '/api/git/webhooks/:provider/:webhookId' })).toBe(true);
    const response = await app.inject({
      method: 'POST',
      url: '/api/git/webhooks/not-a-provider/550e8400-e29b-41d4-a716-446655440061',
      headers: { 'content-type': 'application/json' },
      payload: '{}',
    });
    // The handler's own refusal of an unknown provider, not `requireAuth`'s 401.
    expect(response.statusCode).toBe(404);
    expect(response.json()).toEqual({ error: { code: 'NOT_FOUND', message: 'Unknown provider' } });

    await app.close();
  });

  it('serves the live-updates read behind authentication', async () => {
    const app = await buildServer();
    await registerAllRoutes(app);
    await app.ready();

    expect(app.hasRoute({ method: 'GET', url: '/api/projects/:projectId/git/live-updates' })).toBe(true);
    const response = await app.inject({
      method: 'GET',
      url: '/api/projects/550e8400-e29b-41d4-a716-446655440002/git/live-updates',
    });
    expect(response.statusCode).toBe(401);

    await app.close();
  });

  it('serves the connection read behind authentication', async () => {
    const app = await buildServer();
    await registerAllRoutes(app);
    await app.ready();

    expect(app.hasRoute({ method: 'GET', url: '/api/projects/:projectId/git/connection' })).toBe(true);
    const response = await app.inject({
      method: 'GET',
      url: '/api/projects/550e8400-e29b-41d4-a716-446655440002/git/connection',
    });
    expect(response.statusCode).toBe(401);

    await app.close();
  });

  it('serves re-entering the password behind authentication', async () => {
    const app = await buildServer();
    await registerAllRoutes(app);
    await app.ready();

    expect(app.hasRoute({ method: 'POST', url: '/auth/reauthenticate' })).toBe(true);
    const response = await app.inject({ method: 'POST', url: '/auth/reauthenticate', payload: { password: 'x' } });
    expect(response.statusCode).toBe(401);

    await app.close();
  });
});
