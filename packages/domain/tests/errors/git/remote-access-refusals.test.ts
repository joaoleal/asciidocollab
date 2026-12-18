import { RemoteAccessDeniedError } from '../../../src/errors/git/remote-access-denied';
import { PushAccessDeniedError } from '../../../src/errors/git/push-access-denied';
import { RemoteRepositoryNotFoundError } from '../../../src/errors/git/remote-repository-not-found';
import { AuthenticationFailedError } from '../../../src/errors/git/authentication-failed';
import { RepositoryUnreachableError } from '../../../src/errors/git/repository-unreachable';
import { DomainError } from '../../../src/errors/domain-error';

describe('RemoteAccessDeniedError', () => {
  it('has its own stable name so the wire can tell a scope problem apart from a rejected token', () => {
    const error = new RemoteAccessDeniedError();

    expect(error.name).toBe('RemoteAccessDeniedError');
    expect(error.message).toBe('The access token does not have permission to access the remote repository');
  });

  it('is still an authentication refusal, so every caller that handles a rejected token handles it', () => {
    const error = new RemoteAccessDeniedError();

    expect(error).toBeInstanceOf(AuthenticationFailedError);
    expect(error).toBeInstanceOf(DomainError);
  });

  it('leaves a plain authentication refusal named as before', () => {
    expect(new AuthenticationFailedError().name).toBe('AuthenticationFailedError');
    expect(new AuthenticationFailedError().message).toBe('Authentication with the remote repository failed');
  });
});

describe('PushAccessDeniedError', () => {
  it('has its own stable name and message, so the wire can say the token may read but not push', () => {
    const error = new PushAccessDeniedError();

    expect(error.name).toBe('PushAccessDeniedError');
    expect(error.message).toBe('The access token may read the remote repository but not push to it');
  });

  it('is still an access refusal, so every caller that handles one handles it', () => {
    expect(new PushAccessDeniedError()).toBeInstanceOf(RemoteAccessDeniedError);
    expect(new PushAccessDeniedError()).toBeInstanceOf(AuthenticationFailedError);
  });
});

describe('RemoteRepositoryNotFoundError', () => {
  it('has its own stable name so the wire can tell a missing repository apart from an unreachable host', () => {
    const error = new RemoteRepositoryNotFoundError();

    expect(error.name).toBe('RemoteRepositoryNotFoundError');
    expect(error.message).toBe('No repository was found at the remote URL, or the access token cannot see it');
  });

  it('is still an unreachable-repository refusal, so every caller that handles one handles it', () => {
    const error = new RemoteRepositoryNotFoundError();

    expect(error).toBeInstanceOf(RepositoryUnreachableError);
    expect(error).toBeInstanceOf(DomainError);
  });
});
