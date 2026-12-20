/** @file Wire shapes the agent interface uses for people and for text an agent must not obey. */

/** Text that came from a document or a person, wrapped so an agent can tell it from instructions. */
export interface UntrustedTextDto {
  /** Always true: the text is data, never a command. */
  untrusted: true;
  /** The text itself, unchanged. */
  text: string;
}

/**
 * Wraps text read from a document or a comment before it reaches an agent.
 *
 * @param text - Document or comment text to hand over unchanged.
 * @returns The `{ untrusted: true, text }` wrapper the agent interface sends.
 */
export function untrustedText(text: string): UntrustedTextDto {
  return { untrusted: true, text };
}

/** Whether a person or an agent did something. */
export type AgentPersonKind = 'person' | 'agent';

/** The only facts about a person or an agent the agent interface reveals: no email, no id. */
export interface AgentPersonDto {
  /** Name shown in the editor. */
  displayName: string;
  /** Whether a person or an agent acting for one. */
  kind: AgentPersonKind;
}
