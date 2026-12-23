import pino from 'pino';
import { MCP_LOG_REDACT_PATHS } from '../src/log-redaction.js';

const SECRET = 'leak-canary-5f2e';

/**
 * Builds a real pino logger with the MCP server's redaction, writing every line into `lines`.
 *
 * @param lines - Where the written lines go.
 * @returns The logger.
 */
function capturingLogger(lines: string[]) {
  return pino({ redact: [...MCP_LOG_REDACT_PATHS] }, { write: (chunk: string) => void lines.push(chunk) });
}

describe('MCP server log redaction', () => {
  it.each(['cookie', 'Cookie', 'authorization', 'Authorization', 'x-agent-internal-secret', 'X-Agent-Internal-Secret'])(
    'blanks the %s header of a logged incoming request',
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
    'client_secret',
    'token',
  ])('blanks %s in a logged request body and query', (field) => {
    const lines: string[] = [];
    capturingLogger(lines).info({ req: { body: { [field]: SECRET, keep: 'visible' }, query: { [field]: SECRET } } }, 'probe');

    expect(lines.join('')).not.toContain(SECRET);
    expect(lines.join('')).toContain('visible');
  });

  it.each(['token', 'accessToken', 'mcpToken', 'internalSecret', 'agentInternalSecret'])(
    'blanks the %s an agent-interface call carries, at the top level or one level down',
    (field) => {
      const lines: string[] = [];
      const logger = capturingLogger(lines);
      logger.warn({ [field]: SECRET, keep: 'visible' }, 'probe');
      logger.warn({ call: { [field]: SECRET } }, 'probe');

      expect(lines.join('')).not.toContain(SECRET);
      expect(lines.join('')).toContain('visible');
    },
  );

  it('blanks the authorization and service secret headers of a logged outgoing call', () => {
    const lines: string[] = [];
    capturingLogger(lines).warn({ call: { headers: { authorization: `Bearer ${SECRET}`, 'x-agent-internal-secret': SECRET } } }, 'probe');

    expect(lines.join('')).not.toContain(SECRET);
  });
});
