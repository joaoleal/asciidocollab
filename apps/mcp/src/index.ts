/** @file Starts the MCP server: reads the configuration and listens. */
import { AgentApiClient } from './agent-api-client.js';
import { loadMcpConfig } from './config.js';
import { logger } from './logger.js';
import { createMcpHttpServer } from './server.js';

/** Largest agent-interface answer read: a file at the upload limit, plus room for its headers. */
const RESPONSE_ENVELOPE_BYTES = 1_048_576;

/**
 * Starts the server and stops it on SIGTERM or SIGINT.
 *
 * @returns Resolves once listening.
 */
async function main(): Promise<void> {
  const config = loadMcpConfig();
  const client = new AgentApiClient({
    apiUrl: config.agentApiUrl,
    internalSecret: config.agentInternalSecret,
    requestTimeoutMs: config.requestTimeoutMs,
    maxResponseBytes: config.server.maxUploadBytes + RESPONSE_ENVELOPE_BYTES,
  });
  const mcp = createMcpHttpServer(config.server, { client });
  const port = await mcp.listen(config.port, config.host);
  logger.info({ host: config.host, port }, 'the MCP server listens');
  const shutdown = (): void => {
    void mcp.close().then(() => process.exit(0));
  };
  process.once('SIGTERM', shutdown);
  process.once('SIGINT', shutdown);
}

try {
  await main();
} catch (error: unknown) {
  logger.fatal({ err: error instanceof Error ? error.message : 'unknown' }, 'the MCP server could not start');
  process.exit(1);
}
