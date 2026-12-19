import {
  NotBitbucketDataCenterServerError,
  RemoteAddressNotPermittedError,
  RemoteHostNotAllowedError,
  RemoteHostPrivateAddressError,
  RemoteRequiresHttpsError,
  RemoteUrlHasCredentialsError,
  UserDataCenterServersDisabledError,
  type DomainError,
} from '@asciidocollab/domain';
import type { GitErrorCode } from '@asciidocollab/shared';

/**
 * The wire code for a refusal the egress policy (or a user-named Data Center server's probe) made,
 * narrowest first so the client can say what to do: an `http://` address, an address the exemption never reaches, the
 * administrator's switch, a server that is not Bitbucket, or the generic host refusal. Every handler
 * checks this before its own `RepositoryUnreachableError` mapping, since all of these are narrower
 * kinds of "unreachable".
 *
 * @param error - The use case's refusal.
 * @returns The code, or null when the refusal was not an egress decision.
 */
export function egressRefusalCode(error: DomainError): GitErrorCode | null {
  if (error instanceof RemoteRequiresHttpsError) return 'remote_requires_https';
  if (error instanceof RemoteUrlHasCredentialsError) return 'remote_url_has_credentials';
  if (error instanceof RemoteAddressNotPermittedError) return 'remote_address_not_permitted';
  if (error instanceof UserDataCenterServersDisabledError) return 'datacenter_servers_disabled';
  if (error instanceof NotBitbucketDataCenterServerError) return 'not_bitbucket_datacenter_server';
  if (error instanceof RemoteHostPrivateAddressError) return 'remote_host_private_address';
  if (error instanceof RemoteHostNotAllowedError) return 'remote_host_not_allowed';
  return null;
}
