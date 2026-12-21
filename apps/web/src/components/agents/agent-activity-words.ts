import type { ActiveProjectAgentDto } from '@asciidocollab/shared';

/**
 * Says in words what an active agent is doing, for its row in the project header's list and its mark
 * in the file tree.
 *
 * @param agent - The active agent.
 * @returns A short phrase such as "reading install.adoc" or "waiting for approval".
 */
export function agentActivityWords(agent: Pick<ActiveProjectAgentDto, 'activity' | 'files' | 'lastActivityAt' | 'state'>): string {
  const file = agent.files[0]?.path;
  let words: string;
  switch (agent.activity) {
    case 'WAITING_APPROVAL': {
      words = 'waiting for approval';
      break;
    }
    case 'PROPOSING': {
      words = 'proposing changes';
      break;
    }
    case 'EDITING': {
      words = file === undefined ? 'editing' : `editing ${file}`;
      break;
    }
    case 'READING': {
      // An agent with no recent request is listed for the event stream it holds.
      if (agent.lastActivityAt === null) words = 'listening for changes';
      else words = file === undefined ? 'reading' : `reading ${file}`;
      break;
    }
  }
  return agent.state === 'PAUSED' ? `paused, ${words}` : words;
}
