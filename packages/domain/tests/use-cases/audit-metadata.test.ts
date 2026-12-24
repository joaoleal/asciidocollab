import { withOrigin } from '../../src/use-cases/audit-metadata';
import type { RequestContext } from '../../src/types/request-context';

describe('withOrigin', () => {
  it('omits origin entirely for a background action with no request context', () => {
    expect(withOrigin({ before: 'a', after: 'b' })).toEqual({ before: 'a', after: 'b' });
  });

  it('omits origin when the context carries neither address nor user agent', () => {
    const context: RequestContext = {};

    expect(withOrigin({ before: 'a' }, context)).toEqual({ before: 'a' });
  });

  it('folds in the address alone when that is all the request carried', () => {
    const context: RequestContext = { ipAddress: '203.0.113.7' };

    expect(withOrigin({ before: 'a' }, context)).toEqual({
      before: 'a',
      origin: { ipAddress: '203.0.113.7', userAgent: undefined },
    });
  });

  it('folds in the user agent alone when that is all the request carried', () => {
    const context: RequestContext = { userAgent: 'curl/8.6.0' };

    expect(withOrigin({ before: 'a' }, context)).toEqual({
      before: 'a',
      origin: { ipAddress: undefined, userAgent: 'curl/8.6.0' },
    });
  });

  it('folds in both parts of the origin under a stable key', () => {
    const context: RequestContext = { ipAddress: '203.0.113.7', userAgent: 'curl/8.6.0' };

    expect(withOrigin({ before: 'a' }, context)).toEqual({
      before: 'a',
      origin: { ipAddress: '203.0.113.7', userAgent: 'curl/8.6.0' },
    });
  });

  it('never mutates the metadata it was handed', () => {
    const metadata: Record<string, unknown> = { before: 'a' };

    const result = withOrigin(metadata, { ipAddress: '203.0.113.7' });

    expect(metadata).toEqual({ before: 'a' });
    expect(result).not.toBe(metadata);
  });

  it('names the acting agent on every entry made for its request: grant, client and name', () => {
    const context: RequestContext = {
      ipAddress: '203.0.113.7',
      agent: { grantId: 'grant-1', clientId: 'client-1', agentName: 'Writer' },
    };

    expect(withOrigin({ operation: 'file' }, context)).toEqual({
      operation: 'file',
      via: 'agent',
      grantId: 'grant-1',
      clientId: 'client-1',
      agentName: 'Writer',
      origin: { ipAddress: '203.0.113.7', userAgent: undefined },
    });
  });

  it('names the agent as come through the MCP server, and keeps who asked for the work', () => {
    const context: RequestContext = { via: 'mcp', agent: { grantId: 'grant-1', clientId: 'client-1', agentName: 'Writer' } };

    expect(withOrigin({ via: 'agent', requestedById: 'user-2' }, context)).toEqual({
      via: 'mcp',
      grantId: 'grant-1',
      clientId: 'client-1',
      agentName: 'Writer',
      requestedById: 'user-2',
    });
  });

  it('records that an agent acted through the MCP server when the request came that way', () => {
    const context: RequestContext = { ipAddress: '203.0.113.7', via: 'mcp' };

    expect(withOrigin({ via: 'agent', grantId: 'g' }, context)).toEqual({
      via: 'mcp',
      grantId: 'g',
      origin: { ipAddress: '203.0.113.7', userAgent: undefined },
    });
  });
});
