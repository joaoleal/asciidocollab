import pino from 'pino';
import { MCP_LOG_REDACT_PATHS } from './log-redaction.js';

/** The MCP server's one logger; every field that can carry a token or the service secret is blanked. */
export const logger = pino({
  name: 'mcp',
  level: process.env['ASCIIDOCOLLAB_MCP_LOG_LEVEL'] ?? 'info',
  redact: [...MCP_LOG_REDACT_PATHS],
});
