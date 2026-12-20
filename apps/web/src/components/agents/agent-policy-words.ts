/** @file The words every agent policy view uses, so the header, the section and the consent page agree. */
import type { ProjectAgentDeleteMoveChoice, ProjectAgentPolicyMode } from '@asciidocollab/primitives';

/** The short name of each mode, as the header chip shows it after "Agents:". */
export const POLICY_MODE_SHORT: Readonly<Record<ProjectAgentPolicyMode, string>> = {
  DISABLED: 'off',
  SUGGEST_ONLY: 'suggest only',
  ALLOWED: 'allowed',
};

/** What each mode means, in a sentence. */
export const POLICY_MODE_EXPLANATION: Readonly<Record<ProjectAgentPolicyMode, string>> = {
  DISABLED: 'Agents cannot read or change anything in this project. This is the default until an owner chooses otherwise.',
  SUGGEST_ONLY: 'Agents may read and propose changes; a person accepts or rejects every one.',
  ALLOWED: 'Agents may act within the choices below; anything not switched on stays a suggestion.',
};

/** What each delete-and-move choice means. */
export const DELETE_MOVE_WORDS: Readonly<Record<ProjectAgentDeleteMoveChoice, string>> = {
  NEVER: 'Never',
  WITH_APPROVAL: 'After a person approves',
  WITHOUT_APPROVAL: 'Without approval',
};
