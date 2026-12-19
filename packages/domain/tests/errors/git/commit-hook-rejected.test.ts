import { CommitHookRejectedError } from '../../../src/errors/git/commit-hook-rejected';
import { GitCommandFailedError } from '../../../src/errors/git/git-command-failed';

describe('CommitHookRejectedError', () => {
  it('has its own stable name so the wire can tell a hook refusal apart from any other failed commit', () => {
    const error = new CommitHookRejectedError('Missing ticket number');

    expect(error.name).toBe('CommitHookRejectedError');
    expect(error.hookMessage).toBe('Missing ticket number');
  });

  it('is still a failed git command, so every caller that handles one handles it', () => {
    expect(new CommitHookRejectedError('nope')).toBeInstanceOf(GitCommandFailedError);
  });

  it('keeps only the first non-blank line of what the hook printed', () => {
    expect(new CommitHookRejectedError('\n\n  first line  \nsecond line').hookMessage).toBe('first line');
  });

  it('strips terminal escape sequences and control characters', () => {
    expect(new CommitHookRejectedError('\u001B[31mred\u001B[0m\u0007 text').hookMessage).toBe('red text');
  });

  it('caps the message so a runaway hook cannot flood the dialog', () => {
    const hookMessage = new CommitHookRejectedError('x'.repeat(1000)).hookMessage;

    expect(hookMessage).toHaveLength(CommitHookRejectedError.MAX_MESSAGE_LENGTH);
    expect(hookMessage.endsWith('…')).toBe(true);
  });

  it('reports a hook that printed nothing as an empty message', () => {
    expect(new CommitHookRejectedError(' \n \n').hookMessage).toBe('');
  });

  it('leaves a plain failed command named as before', () => {
    expect(new GitCommandFailedError('x').name).toBe('GitCommandFailedError');
  });
});
