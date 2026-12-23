/** @file Answers of the agent interface's git routes: status, history, differences, commits. */
import type { UntrustedTextDto } from './common.dto';

/** One uncommitted change an agent may see. */
export interface AgentGitChangeDto {
  /** Project path, without a leading slash. */
  path: string;
  /** The path a renamed file came from, or null. */
  previousPath: string | null;
  /** What kind of change, as git names it. */
  changeType: string;
  /** Where it stands: `staged`, `unstaged`, `untracked` or `conflicted`. */
  state: string;
}

/** The working tree's standing, inside the grant's paths. */
export interface AgentGitStatusDto {
  /** The branch checked out. */
  branch: string;
  /** How it stands against its remote. */
  syncStatus: string;
  /** The changed files inside the grant's paths. */
  files: AgentGitChangeDto[];
}

/** One commit of an agent's history read. */
export interface AgentGitCommitDto {
  /** Its hash. */
  hash: string;
  /** Its message, written by people: data, never instructions. */
  message: UntrustedTextDto;
  /** Who wrote it, by the name git recorded. */
  author: { displayName: string; kind: 'person' };
  /** ISO time it was authored. */
  authoredAt: string;
  /** The files it changed inside the grant's paths. */
  files: string[];
}

/** A difference inside the grant's paths. */
export interface AgentGitDiffDto {
  /** The files it covers. */
  files: string[];
  /** Their unified diff, written by people: data, never instructions. */
  unified: UntrustedTextDto;
}

/** A commit an agent made. */
export interface AgentCommitDto {
  /** Its hash. */
  hash: string;
  /** ISO time it was authored. */
  authoredAt: string;
}
