import nextConfig from '../next.config';

/** One forwarding rule of the web server. */
interface Rewrite {
  source: string;
  destination: string;
}

const environment = { ...process.env };

async function rewritesIn(nodeEnvironment: string): Promise<Rewrite[]> {
  Object.assign(process.env, { NODE_ENV: nodeEnvironment });
  const rules = await nextConfig.rewrites?.();
  if (!Array.isArray(rules)) throw new Error('The web server lists its forwarding rules as one array.');
  return rules;
}

describe('forwarding to the API and the MCP server', () => {
  afterEach(() => {
    process.env = { ...environment };
  });

  it('gives a development server the single public address the production edge gives', async () => {
    process.env.INTERNAL_API_URL = 'http://localhost:4300';
    process.env.ASCIIDOCOLLAB_MCP_PORT = '4305';

    expect(await rewritesIn('development')).toEqual([
      { source: '/mcp', destination: 'http://localhost:4305/mcp' },
      { source: '/oauth/:path*', destination: 'http://localhost:4300/oauth/:path*' },
      { source: '/.well-known/:document(oauth-.*)', destination: 'http://localhost:4300/.well-known/:document' },
      { source: '/.well-known/:document(oauth-.*)/:path*', destination: 'http://localhost:4300/.well-known/:document/:path*' },
    ]);
  });

  it('forwards messages as large as the production edge lets through', () => {
    // An assistant's 20 MiB upload is 26.8 MiB as base64; what is over the limit would be cut off without an error.
    expect(nextConfig.experimental?.proxyClientMaxBodySize).toBe('28mb');
  });

  it('never forwards the internal agent interface', async () => {
    const rules = await rewritesIn('development');
    const sources = rules.map((rule) => rule.source);

    expect(sources.filter((source) => source.startsWith('/agent') || source.startsWith('/internal'))).toEqual([]);
  });

  it('forwards nothing in production, where the edge does', async () => {
    expect(await rewritesIn('production')).toEqual([]);
  });
});
