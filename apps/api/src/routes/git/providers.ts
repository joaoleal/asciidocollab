import type { FastifyInstance } from 'fastify';
import { GitProvider as DomainGitProvider } from '@asciidocollab/domain';
import { GIT_PROVIDERS, type GitProvider, type GitProviderAvailabilityDto, type GitProvidersDto } from '@asciidocollab/shared';

/**
 * The hosted providers' public domains. An allowlist entry on one of these (or a subdomain, such as
 * `api.github.com`) can never be a self-hosted Bitbucket Data Center server.
 */
const HOSTED_PROVIDER_DOMAINS: readonly string[] = ['github.com', 'gitlab.com', 'bitbucket.org'];

/** Whether an allowlisted host belongs to one of the hosted providers. */
function isHostedProviderHost(host: string): boolean {
  const normalized = host.trim().toLowerCase();
  return HOSTED_PROVIDER_DOMAINS.some((domain) => normalized === domain || normalized.endsWith(`.${domain}`));
}

/**
 * How a provider may be used on this server. A provider whose connections name their own
 * self-hosted server (Bitbucket Data Center — the domain strategy's `requiresServerUrl`) depends on
 * the administrator's switch: enabled (the default), it is offered without restriction; disabled, the
 * git-worker still reaches such a server when its host is on the egress allowlist, so the provider
 * stays offered — limited to those servers — as long as the allowlist names any host besides the
 * hosted providers'; otherwise no connection can work and it is marked unavailable. Every other
 * provider works wherever its host is allowlisted.
 */
function availabilityOf(
  provider: GitProvider,
  userDataCenterServers: 'enabled' | 'disabled',
  allowedHosts: readonly string[],
): GitProviderAvailabilityDto {
  if (!DomainGitProvider.create(provider).requiresServerUrl || userDataCenterServers === 'enabled') {
    return { provider, available: true, reason: null };
  }
  const someApprovedServer = allowedHosts.some((host) => host.trim().length > 0 && !isHostedProviderHost(host));
  return someApprovedServer
    ? { provider, available: true, reason: 'datacenter_approved_servers_only' }
    : { provider, available: false, reason: 'datacenter_servers_disabled' };
}

/**
 * Registers `GET /api/git/providers` — which git hosting providers a connection can use on this
 * server, read by the connect, initialize and import dialogs so an unusable provider is shown as such
 * before anything is typed. Any authenticated user may call it: it names no project, and it reports
 * only an availability and a reason code, never the allowlisted hosts themselves.
 *
 * @param app - The Fastify instance the endpoint is registered on.
 */
export async function gitProvidersRoutes(app: FastifyInstance): Promise<void> {
  app.get('/api/git/providers', async (_request, reply) => {
    const { userDataCenterServers, egress } = app.config.git;
    const body: GitProvidersDto = {
      providers: GIT_PROVIDERS.map((provider) => availabilityOf(provider, userDataCenterServers, egress.allowedHosts)),
    };
    return reply.status(200).send(body);
  });
}
