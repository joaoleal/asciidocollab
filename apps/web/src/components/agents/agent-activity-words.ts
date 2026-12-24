import type { ActiveProjectAgentDto, AgentAwarenessState } from '@asciidocollab/shared';

/**
 * Says in words what kind of work an agent does.
 *
 * @param activity - The kind of work.
 * @param file - Path of the file it is about, when that is not clear from where the words stand.
 * @returns A short phrase such as "editing" or "reading install.adoc".
 */
export function activityWords(activity: AgentAwarenessState['activity'], file?: string): string {
  switch (activity) {
    case 'WAITING_APPROVAL': {
      return 'waiting for approval';
    }
    case 'PROPOSING': {
      return 'proposing changes';
    }
    case 'EDITING': {
      return file === undefined ? 'editing' : `editing ${file}`;
    }
    case 'READING': {
      return file === undefined ? 'reading' : `reading ${file}`;
    }
  }
}

/**
 * Says in words what an active agent is doing, for its row in the project header's list and its mark
 * in the file tree.
 *
 * @param agent - The active agent.
 * @returns A short phrase such as "reading install.adoc" or "waiting for approval".
 */
export function agentActivityWords(agent: Pick<ActiveProjectAgentDto, 'activity' | 'files' | 'lastActivityAt' | 'state'>): string {
  const listening = agent.activity === 'READING' && agent.lastActivityAt === null;
  // An agent with no recent request is listed for the event stream it holds.
  const words = listening ? 'listening for changes' : activityWords(agent.activity, agent.files[0]?.path);
  return agent.state === 'PAUSED' ? `paused, ${words}` : words;
}
