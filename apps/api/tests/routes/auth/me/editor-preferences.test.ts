import Fastify from 'fastify';
import { GetEditorPreferencesUseCase, SaveEditorPreferencesUseCase } from '@asciidocollab/domain';
import { editorPreferencesRoutes } from '../../../../src/routes/auth/me/editor-preferences';
import { decorateApp } from '../../../helpers/decorate-app';

jest.mock('../../../../src/plugins/require-auth', () => ({
  requireAuth: jest.fn((_request: unknown, _rep: unknown, done: () => void) => done()),
  getAuthenticatedUserId: jest.fn(() => '550e8400-e29b-41d4-a716-446655440001'),
}));

const USER_ID = '550e8400-e29b-41d4-a716-446655440001';

interface StoredPrefs {
  fontSize: number;
  theme: string;
  scrollSyncEnabled?: boolean;
  previewStyle?: string;
  spellcheckEnabled?: boolean;
  privateCommitEmail?: boolean;
  toolbarRows?: number;
  userId?: string;
}

function buildTestServerWithRepo(storedPrefs: StoredPrefs | null = null) {
  const app = Fastify();

  let currentPrefs = storedPrefs;
  const findByUserId = jest.fn().mockImplementation(() =>
    currentPrefs
      ? {
          id: { value: '660e8400-e29b-41d4-a716-446655440001' },
          userId: { value: USER_ID },
          fontSize: currentPrefs.fontSize,
          theme: { value: currentPrefs.theme },
          scrollSyncEnabled: currentPrefs.scrollSyncEnabled ?? false,
          softWrap: true,
          previewStyle: { value: currentPrefs.previewStyle ?? 'print' },
          spellcheckEnabled: currentPrefs.spellcheckEnabled ?? true,
          privateCommitEmail: currentPrefs.privateCommitEmail ?? false,
          toolbarRows: { value: currentPrefs.toolbarRows ?? 2 },
        }
      : null
  );
  const save = jest.fn().mockImplementation((prefs: { userId: { value: string }; fontSize: number; theme: { value: string }; previewStyle: { value: string }; spellcheckEnabled: boolean; privateCommitEmail: boolean; toolbarRows: { value: number } }) => {
    currentPrefs = { userId: prefs.userId.value, fontSize: prefs.fontSize, theme: prefs.theme.value, previewStyle: prefs.previewStyle.value, spellcheckEnabled: prefs.spellcheckEnabled, privateCommitEmail: prefs.privateCommitEmail, toolbarRows: prefs.toolbarRows.value };
  });
  decorateApp(app, 'repos', { editorPreferences: { findByUserId, save } });

  app.register(editorPreferencesRoutes);
  return { app, findByUserId, save, stored: () => currentPrefs };
}

function buildTestServer(storedPrefs: StoredPrefs | null = null) {
  return buildTestServerWithRepo(storedPrefs).app;
}

function putPrefs(app: ReturnType<typeof Fastify>, body: Record<string, unknown>) {
  return app.inject({
    method: 'PUT',
    url: '/auth/me/editor-preferences',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

describe('Editor Preferences Routes', () => {
  test('GET /auth/me/editor-preferences returns defaults when no record exists', async () => {
    const app = buildTestServer(null);
    const response = await app.inject({ method: 'GET', url: '/auth/me/editor-preferences' });
    expect(response.statusCode).toBe(200);
    const body = JSON.parse(response.body);
    expect(body).toHaveProperty('fontSize');
    expect(body).toHaveProperty('theme');
    expect(body.fontSize).toBe(14);
    expect(body.theme).toBe('default');
  });

  test('GET /auth/me/editor-preferences returns saved values after a PUT', async () => {
    const app = buildTestServer({ fontSize: 20, theme: 'high-contrast' });
    const response = await app.inject({ method: 'GET', url: '/auth/me/editor-preferences' });
    expect(response.statusCode).toBe(200);
    const body = JSON.parse(response.body);
    expect(body.fontSize).toBe(20);
    expect(body.theme).toBe('high-contrast');
  });

  test('PUT /auth/me/editor-preferences with valid body returns 204', async () => {
    const app = buildTestServer(null);
    const response = await app.inject({
      method: 'PUT',
      url: '/auth/me/editor-preferences',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ fontSize: 18, theme: 'default' }),
    });
    expect(response.statusCode).toBe(204);
  });

  test('PUT /auth/me/editor-preferences with fontSize: 7 returns 400', async () => {
    const app = buildTestServer(null);
    const response = await app.inject({
      method: 'PUT',
      url: '/auth/me/editor-preferences',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ fontSize: 7, theme: 'default' }),
    });
    expect(response.statusCode).toBe(400);
  });

  test('PUT /auth/me/editor-preferences with theme: "neon" returns 400', async () => {
    const app = buildTestServer(null);
    const response = await app.inject({
      method: 'PUT',
      url: '/auth/me/editor-preferences',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ fontSize: 14, theme: 'neon' }),
    });
    expect(response.statusCode).toBe(400);
  });

  test('GET /auth/me/editor-preferences returns scrollSyncEnabled when record exists', async () => {
    const app = buildTestServer({ fontSize: 14, theme: 'default', scrollSyncEnabled: true });
    const response = await app.inject({ method: 'GET', url: '/auth/me/editor-preferences' });
    expect(response.statusCode).toBe(200);
    const body = JSON.parse(response.body);
    expect(body).toHaveProperty('scrollSyncEnabled', true);
  });

  test('GET /auth/me/editor-preferences returns scrollSyncEnabled: false as default', async () => {
    const app = buildTestServer(null);
    const response = await app.inject({ method: 'GET', url: '/auth/me/editor-preferences' });
    expect(response.statusCode).toBe(200);
    const body = JSON.parse(response.body);
    expect(body).toHaveProperty('scrollSyncEnabled', false);
  });

  test('GET returns the Print previewStyle for a user who has never saved preferences', async () => {
    const app = buildTestServer(null);
    const response = await app.inject({ method: 'GET', url: '/auth/me/editor-preferences' });
    expect(response.statusCode).toBe(200);
    expect(JSON.parse(response.body)).toHaveProperty('previewStyle', 'print');
  });

  test('GET returns the stored previewStyle', async () => {
    const app = buildTestServer({ fontSize: 14, theme: 'default', previewStyle: 'asciidoctor' });
    const response = await app.inject({ method: 'GET', url: '/auth/me/editor-preferences' });
    expect(response.statusCode).toBe(200);
    expect(JSON.parse(response.body)).toHaveProperty('previewStyle', 'asciidoctor');
  });

  test('PUT with previewStyle: "asciidoctor" returns 204 and persists', async () => {
    const app = buildTestServer(null);
    const putResponse = await app.inject({
      method: 'PUT',
      url: '/auth/me/editor-preferences',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ fontSize: 14, theme: 'default', previewStyle: 'asciidoctor' }),
    });
    expect(putResponse.statusCode).toBe(204);

    const getResponse = await app.inject({ method: 'GET', url: '/auth/me/editor-preferences' });
    expect(JSON.parse(getResponse.body)).toHaveProperty('previewStyle', 'asciidoctor');
  });

  test('PUT with previewStyle: "print" returns 204 and persists', async () => {
    const app = buildTestServer(null);
    const putResponse = await app.inject({
      method: 'PUT',
      url: '/auth/me/editor-preferences',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ fontSize: 14, theme: 'default', previewStyle: 'print' }),
    });
    expect(putResponse.statusCode).toBe(204);

    const getResponse = await app.inject({ method: 'GET', url: '/auth/me/editor-preferences' });
    expect(JSON.parse(getResponse.body)).toHaveProperty('previewStyle', 'print');
  });

  test('GET returns a stored print selection, so it survives a new session', async () => {
    const app = buildTestServer({ fontSize: 14, theme: 'default', previewStyle: 'print' });
    const response = await app.inject({ method: 'GET', url: '/auth/me/editor-preferences' });
    expect(response.statusCode).toBe(200);
    expect(JSON.parse(response.body)).toHaveProperty('previewStyle', 'print');
  });

  test('PUT with an out-of-enum previewStyle returns 400', async () => {
    const app = buildTestServer(null);
    const response = await app.inject({
      method: 'PUT',
      url: '/auth/me/editor-preferences',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ fontSize: 14, theme: 'default', previewStyle: 'Asciidocollab' }),
    });
    expect(response.statusCode).toBe(400);
  });

  test('GET returns spellcheck enabled (default)', async () => {
    const app = buildTestServer(null);
    const response = await app.inject({ method: 'GET', url: '/auth/me/editor-preferences' });
    const body = JSON.parse(response.body);
    expect(body).toHaveProperty('spellcheckEnabled', true);
    expect(body).not.toHaveProperty('spellcheckLanguage');
  });

  test('PUT persists spellcheck enabled and GET returns it', async () => {
    const app = buildTestServer(null);
    const putResponse = await app.inject({
      method: 'PUT',
      url: '/auth/me/editor-preferences',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ fontSize: 14, theme: 'default', spellcheckEnabled: false }),
    });
    expect(putResponse.statusCode).toBe(204);

    const getResponse = await app.inject({ method: 'GET', url: '/auth/me/editor-preferences' });
    const body = JSON.parse(getResponse.body);
    expect(body).toHaveProperty('spellcheckEnabled', false);
  });

  test('PUT persists the privacy-preserving commit email opt-in and GET returns it', async () => {
    const app = buildTestServer(null);
    const putResponse = await app.inject({
      method: 'PUT',
      url: '/auth/me/editor-preferences',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ fontSize: 14, theme: 'default', privateCommitEmail: true }),
    });
    expect(putResponse.statusCode).toBe(204);

    const getResponse = await app.inject({ method: 'GET', url: '/auth/me/editor-preferences' });
    const body = JSON.parse(getResponse.body);
    expect(body).toHaveProperty('privateCommitEmail', true);
  });

  test('GET returns the privacy-preserving commit email opt-in disabled by default', async () => {
    const app = buildTestServer(null);
    const response = await app.inject({ method: 'GET', url: '/auth/me/editor-preferences' });
    const body = JSON.parse(response.body);
    expect(body).toHaveProperty('privateCommitEmail', false);
  });

  test('PUT ignores the removed spellcheckLanguage field (now a project setting)', async () => {
    const app = buildTestServer(null);
    const putResponse = await app.inject({
      method: 'PUT',
      url: '/auth/me/editor-preferences',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ fontSize: 14, theme: 'default', spellcheckLanguage: 'fr' }),
    });
    expect(putResponse.statusCode).toBe(204);

    const getResponse = await app.inject({ method: 'GET', url: '/auth/me/editor-preferences' });
    expect(JSON.parse(getResponse.body)).not.toHaveProperty('spellcheckLanguage');
  });

  test('GET returns 401 when unauthenticated', async () => {
    const { requireAuth } = jest.requireMock('../../../../src/plugins/require-auth');
    requireAuth.mockImplementationOnce(
      (_request: unknown, rep: { status: (n: number) => { send: (b: unknown) => void } }, _done: () => void) => {
        rep.status(401).send({ error: 'Unauthorized' });
      }
    );
    const app = buildTestServer(null);
    const response = await app.inject({ method: 'GET', url: '/auth/me/editor-preferences' });
    expect(response.statusCode).toBe(401);
  });
});

describe('Editor Preferences Routes — toolbar rows', () => {
  test('GET returns two rows for a user who has never saved preferences', async () => {
    const app = buildTestServer(null);
    const response = await app.inject({ method: 'GET', url: '/auth/me/editor-preferences' });
    expect(response.statusCode).toBe(200);
    expect(JSON.parse(response.body)).toHaveProperty('toolbarRows', 2);
  });

  test('PUT with one row returns 204 and the next GET returns it', async () => {
    const app = buildTestServer(null);
    const putResponse = await putPrefs(app, { fontSize: 14, theme: 'default', toolbarRows: 1 });
    expect(putResponse.statusCode).toBe(204);

    const getResponse = await app.inject({ method: 'GET', url: '/auth/me/editor-preferences' });
    expect(JSON.parse(getResponse.body)).toHaveProperty('toolbarRows', 1);
  });

  test('PUT without toolbarRows keeps the stored row count', async () => {
    const { app, stored } = buildTestServerWithRepo({ fontSize: 14, theme: 'default', toolbarRows: 1 });
    const putResponse = await putPrefs(app, { fontSize: 18, theme: 'default' });
    expect(putResponse.statusCode).toBe(204);
    expect(stored()).toMatchObject({ fontSize: 18, toolbarRows: 1 });

    const getResponse = await app.inject({ method: 'GET', url: '/auth/me/editor-preferences' });
    expect(JSON.parse(getResponse.body)).toHaveProperty('toolbarRows', 1);
  });

  test.each([3, 0, 1.5, 'two'])('PUT with toolbarRows %p returns 400 and stores nothing', async (toolbarRows) => {
    const { app, save, stored } = buildTestServerWithRepo({ fontSize: 14, theme: 'default', toolbarRows: 1 });
    const response = await putPrefs(app, { fontSize: 20, theme: 'default', toolbarRows });
    expect(response.statusCode).toBe(400);
    expect(save).not.toHaveBeenCalled();
    expect(stored()).toMatchObject({ fontSize: 14, toolbarRows: 1 });
  });

  test('PUT with the numeric string "2" is coerced and stored as the number 2', async () => {
    const { app, stored } = buildTestServerWithRepo({ fontSize: 14, theme: 'default', toolbarRows: 1 });
    const response = await putPrefs(app, { fontSize: 14, theme: 'default', toolbarRows: '2' });
    expect(response.statusCode).toBe(204);
    expect(stored()?.toolbarRows).toBe(2);
  });

  test('a caller only ever reads and writes their own record, whatever user the body names', async () => {
    const { app, findByUserId, save, stored } = buildTestServerWithRepo(null);
    const otherUserId = '550e8400-e29b-41d4-a716-446655440999';

    const putResponse = await putPrefs(app, { fontSize: 14, theme: 'default', toolbarRows: 1, userId: otherUserId });
    expect(putResponse.statusCode).toBe(204);
    await app.inject({ method: 'GET', url: '/auth/me/editor-preferences' });

    for (const [userId] of findByUserId.mock.calls) {
      expect(userId.value).toBe(USER_ID);
    }
    expect(save).toHaveBeenCalledTimes(1);
    expect(stored()?.userId).toBe(USER_ID);
  });
});

describe('Editor Preferences Routes — error paths', () => {
  afterEach(() => jest.restoreAllMocks());

  test('GET returns 500 when use case fails', async () => {
    jest.spyOn(GetEditorPreferencesUseCase.prototype, 'execute').mockResolvedValue({
      success: false,
      error: new Error('db error') as never,
    });
    const app = buildTestServer(null);
    const response = await app.inject({ method: 'GET', url: '/auth/me/editor-preferences' });
    expect(response.statusCode).toBe(500);
    expect(JSON.parse(response.body).error.code).toBe('INTERNAL_ERROR');
  });

  test('PUT returns 400 VALIDATION_ERROR when use case fails', async () => {
    jest.spyOn(SaveEditorPreferencesUseCase.prototype, 'execute').mockResolvedValue({
      success: false,
      error: new Error('invalid theme') as never,
    });
    const app = buildTestServer(null);
    const response = await app.inject({
      method: 'PUT',
      url: '/auth/me/editor-preferences',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ fontSize: 14, theme: 'default' }),
    });
    expect(response.statusCode).toBe(400);
    expect(JSON.parse(response.body).error.code).toBe('VALIDATION_ERROR');
  });
});
