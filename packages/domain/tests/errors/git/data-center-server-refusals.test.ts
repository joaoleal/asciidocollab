import { RemoteAddressNotPermittedError } from '../../../src/errors/git/remote-address-not-permitted';
import { UserDataCenterServersDisabledError } from '../../../src/errors/git/user-data-center-servers-disabled';
import { NotBitbucketDataCenterServerError } from '../../../src/errors/git/not-bitbucket-data-center-server';
import { RemoteHostNotAllowedError } from '../../../src/errors/git/remote-host-not-allowed';
import { RepositoryUnreachableError } from '../../../src/errors/git/repository-unreachable';
import { RemoteHostPrivateAddressError } from '../../../src/errors/git/remote-host-private-address';

describe('Data Center server refusals', () => {
  it('names an address refusal on its own, and keeps it a host-policy refusal', () => {
    const error = new RemoteAddressNotPermittedError();
    expect(error.name).toBe('RemoteAddressNotPermittedError');
    expect(error).toBeInstanceOf(RemoteHostNotAllowedError);
    expect(error.message).not.toMatch(/\d/);
  });

  it('names the administrator switch refusal on its own, and keeps it a host-policy refusal', () => {
    const error = new UserDataCenterServersDisabledError();
    expect(error.name).toBe('UserDataCenterServersDisabledError');
    expect(error).toBeInstanceOf(RemoteHostNotAllowedError);
  });

  it('names a server that is not Bitbucket as unreachable, never as a policy refusal', () => {
    const error = new NotBitbucketDataCenterServerError();
    expect(error.name).toBe('NotBitbucketDataCenterServerError');
    expect(error).toBeInstanceOf(RepositoryUnreachableError);
    expect(error).not.toBeInstanceOf(RemoteHostNotAllowedError);
  });

  it('names an allowlisted host on a private network on its own, and keeps it a host-policy refusal', () => {
    const error = new RemoteHostPrivateAddressError();
    expect(error.name).toBe('RemoteHostPrivateAddressError');
    expect(error).toBeInstanceOf(RemoteHostNotAllowedError);
    expect(error.message).not.toMatch(/\d/);
  });
});
