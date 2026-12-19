import { RemoteHostNotAllowedError } from '../../../src/errors/git/remote-host-not-allowed';
import { RepositoryUnreachableError } from '../../../src/errors/git/repository-unreachable';
import { DomainError } from '../../../src/errors/domain-error';

describe('RemoteHostNotAllowedError', () => {
  it('has its own stable name so the wire can tell it apart from an unreachable remote', () => {
    const error = new RemoteHostNotAllowedError();

    expect(error.name).toBe('RemoteHostNotAllowedError');
    expect(error.message).toBe('The remote repository host is not allowed by the server');
  });

  it('carries no address or host detail in its message', () => {
    const error = new RemoteHostNotAllowedError();

    expect(error.message).not.toMatch(/\d/);
    expect(error.message).not.toContain('"');
  });

  it('is still an unreachable-repository refusal, so every caller that handles one handles it', () => {
    const error = new RemoteHostNotAllowedError();

    expect(error).toBeInstanceOf(RemoteHostNotAllowedError);
    expect(error).toBeInstanceOf(RepositoryUnreachableError);
    expect(error).toBeInstanceOf(DomainError);
    expect(error).toBeInstanceOf(Error);
  });

  it('leaves a plain unreachable refusal named as before', () => {
    expect(new RepositoryUnreachableError().name).toBe('RepositoryUnreachableError');
  });
});
