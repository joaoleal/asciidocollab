import { commandText, CONNECT_GUIDES, isThisComputerOnly, settingsText } from '@/lib/agents/connect-guides';

const URL_OF_SERVER = 'https://docs.example.com/mcp';

/**
 * Everything a guide tells the person to paste, in order.
 *
 * @param clientId - Which program.
 * @param serverUrl - The address filled in.
 * @returns Commands as text; settings as their file and parsed JSON.
 */
function pasted(clientId: string, serverUrl = URL_OF_SERVER): unknown[] {
  return (CONNECT_GUIDES[clientId]?.steps ?? []).flatMap((step): unknown[] => {
    if ('command' in step) return [commandText(step.command, serverUrl)];
    if ('file' in step) return [[step.file, JSON.parse(settingsText(step.settings, serverUrl))]];
    return [];
  });
}

describe('the connection guides', () => {
  it.each([
    [
      'https://claude.ai/oauth/claude-code-client-metadata',
      ['claude mcp add --transport http asciidocollab https://docs.example.com/mcp', '/mcp'],
    ],
    [
      'https://vscode.dev/oauth/client-metadata.json',
      [['.vscode/mcp.json', { servers: { asciidocollab: { type: 'http', url: URL_OF_SERVER } } }]],
    ],
    ['https://github.com/copilot/cli/client-metadata.json', ['copilot mcp add --transport http asciidocollab https://docs.example.com/mcp']],
    [
      'asciidocollab-copilot-cli',
      [
        [
          '~/.copilot/mcp-config.json',
          { mcpServers: { asciidocollab: { type: 'http', url: URL_OF_SERVER, tools: ['*'], oauthClientId: 'asciidocollab-copilot-cli' } } },
        ],
      ],
    ],
    [
      'https://chatgpt.com/oauth/codex/client.json',
      ['codex mcp add asciidocollab --url https://docs.example.com/mcp', 'codex mcp login asciidocollab'],
    ],
    [
      'https://antigravity.google/oauth/client-metadata.json',
      [['~/.gemini/config/mcp_config.json', { mcpServers: { asciidocollab: { serverUrl: URL_OF_SERVER } } }]],
    ],
    [
      'https://opencode.ai/oauth/opencode/client.json',
      ['opencode mcp add asciidocollab --url https://docs.example.com/mcp', 'opencode mcp auth asciidocollab'],
    ],
    [
      'asciidocollab-cursor',
      [['~/.cursor/mcp.json', { mcpServers: { asciidocollab: { url: URL_OF_SERVER, auth: { CLIENT_ID: 'asciidocollab-cursor' } } } }]],
    ],
    [
      'asciidocollab-gemini-cli',
      [
        [
          '~/.gemini/settings.json',
          { mcpServers: { asciidocollab: { httpUrl: URL_OF_SERVER, oauth: { enabled: true, clientId: 'asciidocollab-gemini-cli' } } } },
        ],
        '/mcp auth asciidocollab',
      ],
    ],
    [
      'asciidocollab-junie',
      [['~/.junie/mcp/mcp.json', { mcpServers: { asciidocollab: { url: URL_OF_SERVER, oauth: { clientId: 'asciidocollab-junie' } } } }]],
    ],
  ])('gives %s its exact settings', (clientId, expected) => {
    expect(pasted(clientId)).toEqual(expected);
  });

  it('points a second way in at a guide that exists', () => {
    for (const guide of Object.values(CONNECT_GUIDES)) {
      if (guide?.fallbackClientId !== undefined) expect(CONNECT_GUIDES[guide.fallbackClientId]).toBeDefined();
    }
  });
});

describe('commandText', () => {
  it('quotes an address a shell would act on', () => {
    expect(pasted('https://chatgpt.com/oauth/codex/client.json', 'http://[::1]:3000/mcp')[0]).toBe(
      "codex mcp add asciidocollab --url 'http://[::1]:3000/mcp'",
    );
    expect(pasted('https://chatgpt.com/oauth/codex/client.json', "https://x.example/$(id)';&/mcp")[0]).toBe(
      String.raw`codex mcp add asciidocollab --url 'https://x.example/$(id)'\'';&/mcp'`,
    );
  });
});

describe('settingsText', () => {
  it('keeps an address with quotes inside its own JSON value', () => {
    const address = String.raw`https://x.example/"},"evil":{"a":"\mcp`;
    expect(JSON.parse(settingsText({ servers: { a: { url: '{server-url}' } } }, address))).toEqual({ servers: { a: { url: address } } });
  });
});

describe('isThisComputerOnly', () => {
  it.each(['http://localhost:3000/mcp', 'http://127.0.0.1/mcp', 'http://127.1.2.3:80/mcp', 'http://[::1]:3000/mcp'])('says so of %s', (address) => {
    expect(isThisComputerOnly(address)).toBe(true);
  });

  it.each(['https://docs.example.com/mcp', 'https://localhost.example.com/mcp', 'https://127.0.0.1.nip.io/mcp', 'not an address'])(
    'does not say so of %s',
    (address) => {
      expect(isThisComputerOnly(address)).toBe(false);
    },
  );
});
