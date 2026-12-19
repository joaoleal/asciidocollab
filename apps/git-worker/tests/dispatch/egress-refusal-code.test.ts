import {
  AuthenticationFailedError,
  NotBitbucketDataCenterServerError,
  RemoteAddressNotPermittedError,
  RemoteHostNotAllowedError,
  RemoteHostPrivateAddressError,
  RemoteRequiresHttpsError,
  RemoteUrlHasCredentialsError,
  RepositoryUnreachableError,
  UserDataCenterServersDisabledError,
} from '@asciidocollab/domain';
import { egressRefusalCode } from '../../src/dispatch/egress-refusal-code.js';

describe('egressRefusalCode', () => {
  it.each([
    [new RemoteRequiresHttpsError(), 'remote_requires_https'],
    [new RemoteUrlHasCredentialsError(), 'remote_url_has_credentials'],
    [new RemoteAddressNotPermittedError(), 'remote_address_not_permitted'],
    [new UserDataCenterServersDisabledError(), 'datacenter_servers_disabled'],
    [new NotBitbucketDataCenterServerError(), 'not_bitbucket_datacenter_server'],
    [new RemoteHostPrivateAddressError(), 'remote_host_private_address'],
    [new RemoteHostNotAllowedError(), 'remote_host_not_allowed'],
  ])('names %p by its own code', (error, code) => {
    expect(egressRefusalCode(error)).toBe(code);
  });

  it.each([[new RepositoryUnreachableError()], [new AuthenticationFailedError()]])(
    'leaves %p to the handler',
    (error) => {
      expect(egressRefusalCode(error)).toBeNull();
    },
  );
});
