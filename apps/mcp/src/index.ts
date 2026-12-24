/** @file Starts the MCP server: reads the configuration and listens. */
import { AgentApiClient } from './agent-api-client.js';
import { MAX_ANSWER_BYTES } from './answers.js';
import { loadMcpConfig } from './config.js';
import { logger } from './logger.js';
import { createMcpHttpServer } from './server.js';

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
    maxResponseBytes: MAX_ANSWER_BYTES,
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
