import {
  AuthenticationFailedError,
  RemoteAccessDeniedError,
  RemoteRepositoryNotFoundError,
  RepositoryUnreachableError,
} from '@asciidocollab/domain';
import { remoteRefusalCode } from '../../src/dispatch/remote-refusal-code.js';

describe('remoteRefusalCode', () => {
  it.each([
    [new RemoteAccessDeniedError(), 'remote_access_denied'],
    [new RemoteRepositoryNotFoundError(), 'remote_repository_not_found'],
  ])('names %p by its own code', (error, code) => {
    expect(remoteRefusalCode(error)).toBe(code);
  });

  it.each([[new RepositoryUnreachableError()], [new AuthenticationFailedError()]])(
    'leaves %p to the handler',
    (error) => {
      expect(remoteRefusalCode(error)).toBeNull();
    },
  );
});
