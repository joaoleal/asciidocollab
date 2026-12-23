import Fastify from 'fastify';
import pino from 'pino';
import { API_LOG_REDACT_PATHS, API_LOG_SERIALIZERS } from '../../src/lib/log-redaction';

const SECRET = 'leak-canary-7f3a';

/**
 * A Fastify server logging as the API does, writing every line into `lines`, with one route that answers
 * every GET.
 *
 * @param lines - Where the log lines go.
 * @returns The ready server.
 */
async function loggingServer(lines: string[]) {
  const app = Fastify({
    logger: { level: 'info', redact: [...API_LOG_REDACT_PATHS], serializers: API_LOG_SERIALIZERS, stream: { write: (chunk: string) => void lines.push(chunk) } },
  });
  app.get('/*', async () => ({ ok: true }));
  await app.ready();
  return app;
}

/** A real pino logger with the API's redaction, writing every line into `lines`. */
function capturingLogger(lines: string[]) {
  return pino({ redact: [...API_LOG_REDACT_PATHS] }, { write: (chunk: string) => void lines.push(chunk) });
}

describe('API log redaction', () => {
  it.each(['authorization', 'dpop', 'cookie'])('blanks the %s header of a logged request', (header) => {
    const lines: string[] = [];
    capturingLogger(lines).info({ req: { method: 'GET', url: '/agent/v1/me', headers: { [header]: `DPoP ${SECRET}` } } }, 'probe');

    expect(lines.join('')).not.toContain(SECRET);
    expect(JSON.parse(lines[0]).req.headers[header]).toBe('[Redacted]');
    expect(JSON.parse(lines[0]).req.url).toBe('/agent/v1/me');
  });

  it('blanks the consent page’s request id in a logged request’s address', async () => {
    const lines: string[] = [];
    const app = await loggingServer(lines);
    await app.inject({ method: 'GET', url: `/auth/me/agent-consent?requestId=${SECRET}` });
    await app.close();

    const logged = lines.join('');
    expect(logged).toContain('/auth/me/agent-consent?requestId=');
    expect(logged).not.toContain(SECRET);
  });

  it.each([
    'refresh_token',
    'access_token',
    'code',
    'code_verifier',
    'device_code',
    'user_code',
    'subject_token',
    'subject_dpop',
    'client_secret',
    'requestId',
    'userCode',
    'token',
    'email',
    'password',
  ])('blanks %s in a logged request’s query string, keeping every other parameter', async (field) => {
    const lines: string[] = [];
    const app = await loggingServer(lines);
    await app.inject({ method: 'GET', url: `/oauth/probe?state=kept-state&${field}=${SECRET}&limit=5` });
    await app.close();

    expect(lines.join('')).not.toContain(SECRET);
    const urls = lines.map((line) => JSON.parse(line)).flatMap((entry) => (entry.req === undefined ? [] : [entry.req.url]));
    expect(urls).toEqual([`/oauth/probe?state=kept-state&${field}=%5BRedacted%5D&limit=5`]);
  });

  it.each([
    'refresh_token',
    'access_token',
    'code',
    'code_verifier',
    'device_code',
    'user_code',
    'subject_token',
    'subject_dpop',
    'client_secret',
  ])('blanks %s in a logged request body', (field) => {
    const lines: string[] = [];
    capturingLogger(lines).info({ req: { method: 'POST', url: '/oauth/token', body: { [field]: SECRET, grant_type: 'refresh_token' } } }, 'probe');

    expect(lines.join('')).not.toContain(SECRET);
    const logged = JSON.parse(lines[0]);
    expect(logged.req.body[field]).toBe('[Redacted]');
    expect(logged.req.body.grant_type).toBe('refresh_token');
  });

  it('blanks the device page’s typed user code and the consent page’s request id', () => {
    const lines: string[] = [];
    capturingLogger(lines).info({ req: { body: { userCode: SECRET, requestId: SECRET, approve: true } } }, 'probe');

    expect(lines.join('')).not.toContain(SECRET);
    expect(JSON.parse(lines[0]).req.body.approve).toBe(true);
  });

  it('still blanks the browser credentials it always did', () => {
    const lines: string[] = [];
    capturingLogger(lines).info(
      { req: { body: { password: SECRET, currentPassword: SECRET, newPassword: SECRET, token: SECRET, email: SECRET, accountUsername: SECRET } } },
      'probe',
    );

    expect(lines.join('')).not.toContain(SECRET);
  });
});
