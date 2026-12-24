import type { PreconfiguredAgentClient } from '@asciidocollab/domain';
import { SHIPPED_AGENT_CLIENT_IDS } from '@asciidocollab/primitives';

/**
 * The programs people may connect without an administrator's approval first. They are starting data: the API adds an
 * entry at start only while its `clientId` has no row, so what an administrator suspends or removes stays so. Nothing
 * else in the server names a program.
 *
 * An entry whose `clientId` is an address has an ID page, and its name and return addresses are the page's own, word
 * for word; any other text would be reported to administrators as a change of the program within a day. The others are
 * known by a fixed id people put in the program's settings.
 */
export const PRECONFIGURED_AGENT_CLIENTS: readonly PreconfiguredAgentClient[] = [
  {
    clientId: 'https://claude.ai/oauth/claude-code-client-metadata',
    name: 'Claude Code',
    redirectUris: ['http://localhost/callback', 'http://127.0.0.1/callback'],
  },
  {
    clientId: 'https://vscode.dev/oauth/client-metadata.json',
    name: 'Visual Studio Code',
    redirectUris: ['http://127.0.0.1:33418/', 'https://vscode.dev/redirect'],
  },
  {
    clientId: 'https://github.com/copilot/cli/client-metadata.json',
    name: 'GitHub Copilot CLI',
    redirectUris: ['http://127.0.0.1/', 'http://127.0.0.1/callback'],
  },
  {
    clientId: 'https://chatgpt.com/oauth/codex/client.json',
    name: 'Codex',
    redirectUris: ['http://127.0.0.1/callback', 'http://localhost/callback'],
  },
  {
    clientId: 'https://antigravity.google/oauth/client-metadata.json',
    name: 'Google Antigravity',
    redirectUris: ['https://antigravity.google/oauth-callback'],
  },
  {
    clientId: 'https://opencode.ai/oauth/opencode/client.json',
    name: 'opencode',
    redirectUris: ['http://127.0.0.1/callback', 'http://localhost/callback', 'http://127.0.0.1/mcp/oauth/callback'],
  },
  {
    clientId: SHIPPED_AGENT_CLIENT_IDS.cursor,
    name: 'Cursor',
    redirectUris: ['http://localhost:8787/callback', 'https://www.cursor.com/agents/mcp/oauth/callback'],
  },
  {
    clientId: SHIPPED_AGENT_CLIENT_IDS.geminiCli,
    name: 'Gemini CLI',
    redirectUris: ['http://localhost/oauth/callback'],
  },
  {
    clientId: SHIPPED_AGENT_CLIENT_IDS.junie,
    name: 'JetBrains Junie',
    redirectUris: ['http://localhost/callback'],
  },
  {
    clientId: SHIPPED_AGENT_CLIENT_IDS.copilotCli,
    name: 'GitHub Copilot CLI (fixed ID)',
    redirectUris: ['http://127.0.0.1/', 'http://127.0.0.1/callback'],
  },
];
