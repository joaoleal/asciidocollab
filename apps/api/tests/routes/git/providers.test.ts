import Fastify from 'fastify';
import { gitProvidersRoutes } from '../../../src/routes/git/providers';

async function buildApp(git: { userDataCenterServers: 'enabled' | 'disabled'; egress: { allowedHosts: string[] } }) {
  const app = Fastify();
  app.decorate('config', { git } as never);
  await app.register(gitProvidersRoutes);
  await app.ready();
  return app;
}

const HOSTED_ONLY = ['github.com', 'gitlab.com', 'bitbucket.org'];

describe('GET /api/git/providers', () => {
  it('offers every provider when users may name their own Data Center server', async () => {
    const app = await buildApp({ userDataCenterServers: 'enabled', egress: { allowedHosts: HOSTED_ONLY } });

    const response = await app.inject({ method: 'GET', url: '/api/git/providers' });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      providers: [
        { provider: 'github', available: true, reason: null },
        { provider: 'gitlab', available: true, reason: null },
        { provider: 'bitbucket', available: true, reason: null },
        { provider: 'bitbucket-datacenter', available: true, reason: null },
      ],
    });

    await app.close();
  });

  it('marks Data Center unavailable when user-named servers are off and only hosted providers are allowlisted', async () => {
    const app = await buildApp({ userDataCenterServers: 'disabled', egress: { allowedHosts: HOSTED_ONLY } });

    const response = await app.inject({ method: 'GET', url: '/api/git/providers' });

    expect(response.json().providers).toContainEqual({
      provider: 'bitbucket-datacenter',
      available: false,
      reason: 'datacenter_servers_disabled',
    });
    expect(response.json().providers.filter((entry: { available: boolean }) => entry.available)).toHaveLength(3);

    await app.close();
  });

  it('keeps Data Center available, limited to approved servers, when the allowlist names a host of its own', async () => {
    const app = await buildApp({
      userDataCenterServers: 'disabled',
      egress: { allowedHosts: [...HOSTED_ONLY, 'bitbucket.corp.example'] },
    });

    const response = await app.inject({ method: 'GET', url: '/api/git/providers' });

    expect(response.json().providers).toContainEqual({
      provider: 'bitbucket-datacenter',
      available: true,
      reason: 'datacenter_approved_servers_only',
    });

    await app.close();
  });

  it('does not count a subdomain of a hosted provider as a Data Center server', async () => {
    const app = await buildApp({
      userDataCenterServers: 'disabled',
      egress: { allowedHosts: [...HOSTED_ONLY, 'api.github.com', 'API.Bitbucket.org'] },
    });

    const response = await app.inject({ method: 'GET', url: '/api/git/providers' });

    expect(response.json().providers).toContainEqual({
      provider: 'bitbucket-datacenter',
      available: false,
      reason: 'datacenter_servers_disabled',
    });

    await app.close();
  });

  it('never reveals which hosts the administrator allowlisted', async () => {
    const app = await buildApp({
      userDataCenterServers: 'disabled',
      egress: { allowedHosts: [...HOSTED_ONLY, 'bitbucket.corp.example'] },
    });

    const response = await app.inject({ method: 'GET', url: '/api/git/providers' });

    expect(response.body).not.toContain('corp.example');

    await app.close();
  });
});
