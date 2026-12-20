import pino from 'pino';
import { API_LOG_REDACT_PATHS } from '../../src/lib/log-redaction';

const SECRET = 'leak-canary-7f3a';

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
  ])('blanks %s in a logged request body and query', (field) => {
    const lines: string[] = [];
    capturingLogger(lines).info(
      { req: { method: 'POST', url: '/oauth/token', body: { [field]: SECRET, grant_type: 'refresh_token' }, query: { [field]: SECRET } } },
      'probe',
    );

    expect(lines.join('')).not.toContain(SECRET);
    const logged = JSON.parse(lines[0]);
    expect(logged.req.body[field]).toBe('[Redacted]');
    expect(logged.req.query[field]).toBe('[Redacted]');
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
