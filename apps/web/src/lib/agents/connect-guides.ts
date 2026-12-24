/**
 * How to connect each program this version has instructions for, as plain data keyed by `client_id`. Whoever adds a
 * program adds an entry here; nothing else names one.
 */
import { SHIPPED_AGENT_CLIENT_IDS } from '@asciidocollab/primitives';

/** Stands for the server's address in a guide until it is shown; no real setting holds this text. */
const SERVER_URL = '{server-url}';

/** The name every guide gives this server in the program's settings. */
const SERVER_NAME = 'asciidocollab';

/** A JSON value of a settings file. */
export type SettingsValue = string | boolean | readonly SettingsValue[] | { readonly [key: string]: SettingsValue };

/** One thing to do: a sentence, and what to type or to put in a file for it. */
export type ConnectStep =
  | { readonly text: string }
  | { readonly text: string; readonly command: readonly string[] }
  | { readonly text: string; readonly file: string; readonly settings: SettingsValue };

/** The steps that connect one program. */
export interface ConnectGuide {
  /** What to do, in order. */
  readonly steps: readonly ConnectStep[];
  /** The `client_id` of the same program's second way in, offered under this one while it is approved. */
  readonly fallbackClientId?: string;
}

/** The step after a settings file was written, for a program that asks to sign in by itself. */
const SIGN_IN_WHEN_ASKED: ConnectStep = {
  text: 'Restart the program. When it asks you to sign in, choose what it may do in the browser window that opens.',
};

/** Every guide, by the `client_id` of the program it is for. */
export const CONNECT_GUIDES: Readonly<Partial<Record<string, ConnectGuide>>> = {
  'https://claude.ai/oauth/claude-code-client-metadata': {
    steps: [
      { text: 'Add the server in a terminal:', command: ['claude', 'mcp', 'add', '--transport', 'http', SERVER_NAME, SERVER_URL] },
      { text: 'Start Claude Code, type this and sign in to asciidocollab:', command: ['/mcp'] },
    ],
  },
  'https://vscode.dev/oauth/client-metadata.json': {
    steps: [
      {
        text: 'Add this file to the folder you work in:',
        file: '.vscode/mcp.json',
        settings: { servers: { [SERVER_NAME]: { type: 'http', url: SERVER_URL } } },
      },
      { text: 'Start the server in Visual Studio Code. When it asks you to sign in, choose what it may do in the browser window that opens.' },
    ],
  },
  'https://github.com/copilot/cli/client-metadata.json': {
    steps: [
      { text: 'Add the server in a terminal:', command: ['copilot', 'mcp', 'add', '--transport', 'http', SERVER_NAME, SERVER_URL] },
      SIGN_IN_WHEN_ASKED,
    ],
    fallbackClientId: SHIPPED_AGENT_CLIENT_IDS.copilotCli,
  },
  [SHIPPED_AGENT_CLIENT_IDS.copilotCli]: {
    steps: [
      {
        text: 'Put this in the settings file:',
        file: '~/.copilot/mcp-config.json',
        settings: {
          mcpServers: { [SERVER_NAME]: { type: 'http', url: SERVER_URL, tools: ['*'], oauthClientId: SHIPPED_AGENT_CLIENT_IDS.copilotCli } },
        },
      },
      SIGN_IN_WHEN_ASKED,
    ],
  },
  'https://chatgpt.com/oauth/codex/client.json': {
    steps: [
      { text: 'Add the server in a terminal:', command: ['codex', 'mcp', 'add', SERVER_NAME, '--url', SERVER_URL] },
      { text: 'Sign in:', command: ['codex', 'mcp', 'login', SERVER_NAME] },
    ],
  },
  'https://antigravity.google/oauth/client-metadata.json': {
    steps: [
      {
        text: 'Put this in the settings file:',
        file: '~/.gemini/config/mcp_config.json',
        settings: { mcpServers: { [SERVER_NAME]: { serverUrl: SERVER_URL } } },
      },
      SIGN_IN_WHEN_ASKED,
    ],
  },
  'https://opencode.ai/oauth/opencode/client.json': {
    steps: [
      { text: 'Add the server in a terminal:', command: ['opencode', 'mcp', 'add', SERVER_NAME, '--url', SERVER_URL] },
      { text: 'Sign in:', command: ['opencode', 'mcp', 'auth', SERVER_NAME] },
    ],
  },
  [SHIPPED_AGENT_CLIENT_IDS.cursor]: {
    steps: [
      {
        text: 'Put this in the settings file:',
        file: '~/.cursor/mcp.json',
        settings: { mcpServers: { [SERVER_NAME]: { url: SERVER_URL, auth: { CLIENT_ID: SHIPPED_AGENT_CLIENT_IDS.cursor } } } },
      },
      SIGN_IN_WHEN_ASKED,
    ],
  },
  [SHIPPED_AGENT_CLIENT_IDS.geminiCli]: {
    steps: [
      {
        text: 'Put this in the settings file:',
        file: '~/.gemini/settings.json',
        settings: {
          mcpServers: { [SERVER_NAME]: { httpUrl: SERVER_URL, oauth: { enabled: true, clientId: SHIPPED_AGENT_CLIENT_IDS.geminiCli } } },
        },
      },
      { text: 'Start Gemini CLI, type this and sign in:', command: ['/mcp', 'auth', SERVER_NAME] },
    ],
  },
  [SHIPPED_AGENT_CLIENT_IDS.junie]: {
    steps: [
      {
        text: 'Put this in the settings file:',
        file: '~/.junie/mcp/mcp.json',
        settings: { mcpServers: { [SERVER_NAME]: { url: SERVER_URL, oauth: { clientId: SHIPPED_AGENT_CLIENT_IDS.junie } } } },
      },
      SIGN_IN_WHEN_ASKED,
    ],
  },
};

/**
 * Whether an ID is only a program's second way in, for people whose program cannot sign in by itself.
 *
 * @param clientId - The `client_id` asked about.
 * @returns True when some guide offers it as its fallback.
 */
export function isFallbackClientId(clientId: string): boolean {
  return Object.values(CONNECT_GUIDES).some((guide) => guide?.fallbackClientId === clientId);
}

/** What a shell reads as one plain word, with nothing to expand. */
const PLAIN_WORD = /^[\w@%+=:,./-]+$/;

/**
 * Writes a command as a person pastes it into a terminal. An address with characters a shell would act on is quoted.
 *
 * @param command - The words of the command, the server's address left open.
 * @param serverUrl - The address to fill in.
 * @returns One line.
 */
export function commandText(command: readonly string[], serverUrl: string): string {
  return command
    .map((word) => (word === SERVER_URL ? serverUrl : word))
    .map((word) => (PLAIN_WORD.test(word) ? word : `'${word.replaceAll("'", String.raw`'\''`)}'`))
    .join(' ');
}

/**
 * Writes a settings file's content as JSON, with the address escaped like any other value.
 *
 * @param settings - The content, the server's address left open.
 * @param serverUrl - The address to fill in.
 * @returns Indented JSON.
 */
export function settingsText(settings: SettingsValue, serverUrl: string): string {
  return JSON.stringify(settings, (_key, value: unknown) => (value === SERVER_URL ? serverUrl : value), 2);
}

/**
 * Whether an address only works on the computer the server itself runs on.
 *
 * @param serverUrl - The MCP server's address.
 * @returns True for `localhost` and the loopback addresses.
 */
export function isThisComputerOnly(serverUrl: string): boolean {
  if (!URL.canParse(serverUrl)) return false;
  const { hostname } = new URL(serverUrl);
  return hostname === 'localhost' || hostname === '[::1]' || /^127(?:\.\d{1,3}){3}$/.test(hostname);
}
