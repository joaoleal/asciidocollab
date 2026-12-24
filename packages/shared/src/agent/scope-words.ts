/** @file The agent permissions in words, said the same way to the person who gives them and to the agent. */
import type { AgentScope } from '@asciidocollab/primitives';

/** Each scope as a phrase that starts with a verb. */
export const AGENT_SCOPE_WORDS: Readonly<Record<AgentScope, string>> = {
  'projects:read': 'See which projects it can work in',
  'files:read': 'Read files',
  'review:read': 'Read comments and suggestions',
  'review:write': 'Suggest changes and comment',
  'files:write': 'Edit files directly',
  'files:create': 'Create and upload files',
  'files:delete': 'Delete and move files',
  'git:read': 'See git history',
  'git:commit': 'Commit, and ask for pushes',
};
