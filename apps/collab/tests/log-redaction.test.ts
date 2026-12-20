import pino from 'pino';
import { COLLAB_LOG_REDACT_PATHS } from '../src/log-redaction.js';

const SECRET = 'leak-canary-9c1d';

/** A real pino logger with collab's redaction, writing every line into `lines`. */
function capturingLogger(lines: string[]) {
  return pino({ redact: [...COLLAB_LOG_REDACT_PATHS] }, { write: (chunk: string) => void lines.push(chunk) });
}

describe('collab log redaction', () => {
  it.each(['cookie', 'Cookie', 'authorization', 'Authorization', 'dpop', 'DPoP'])(
    'blanks the %s header of a logged request',
    (header) => {
      const lines: string[] = [];
      capturingLogger(lines).info({ req: { headers: { [header]: SECRET } } }, 'probe');

      expect(lines.join('')).not.toContain(SECRET);
    },
  );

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
    capturingLogger(lines).info({ req: { body: { [field]: SECRET, keep: 'visible' }, query: { [field]: SECRET } } }, 'probe');

    expect(lines.join('')).not.toContain(SECRET);
    expect(lines.join('')).toContain('visible');
  });
});
