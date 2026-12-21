import { randomUUID } from 'crypto';
import type { PendingActionKind, ProjectAgentPolicyMode } from '@asciidocollab/primitives';
import { Notification, NOTIFICATION_TEXT_MAX_LENGTH } from '../../entities/notification';
import type { DomainError } from '../../errors/domain-error';
import type { NotificationRepository } from '../../ports/notification/notification.repository';
import type { Clock } from '../../ports/time/clock';
import type { Result } from '../../types/result';
import { NotificationId } from '../../value-objects/ids/notification-id';
import { ProjectId } from '../../value-objects/ids/project-id';
import { UserId } from '../../value-objects/ids/user-id';

/** Why an agent lost access, as its user is told; the leaked-credential causes say which credential. */
export type AgentRevokedCause =
  | 'RIGHTS_CHANGED'
  | 'PASSWORD_CHANGED'
  | 'PASSWORD_RESET'
  | 'CODE_REUSE'
  | 'REFRESH_REUSE'
  | 'KEY_MISMATCH';

/** Which of a grant's quotas was reached: a day's changes, open suggestions in one project, or suggestions in one proposal. */
export type AgentQuotaKind = 'edits' | 'open_suggestions' | 'suggestions_per_proposal';

/**
 * What a notice says, one variant per kind. Strings that came from an agent or a person (names, an
 * excerpt) are inserted as plain text; every other word comes from the templates here.
 */
export type NotificationContent =
  | {
      readonly kind: 'AGENT_PAUSED_QUOTA';
      readonly agentName: string;
      readonly quota: AgentQuotaKind;
      readonly limit: number;
    }
  | {
      readonly kind: 'AGENT_DISCONNECTED_BY_OWNER';
      readonly agentName: string;
      readonly projectName: string;
      readonly ownerName: string;
    }
  | { readonly kind: 'AGENT_REVOKED'; readonly agentName: string; readonly cause: AgentRevokedCause }
  | { readonly kind: 'AGENT_IDLE_REVOKED'; readonly agentName: string; readonly idleDays: number }
  | {
      readonly kind: 'PROPOSAL_WAITING';
      readonly agentName: string;
      readonly projectName: string;
      readonly suggestionCount: number;
    }
  | {
      readonly kind: 'PENDING_ACTION_WAITING';
      readonly agentName: string;
      readonly projectName: string;
      readonly action: PendingActionKind;
    }
  | {
      readonly kind: 'PROJECT_AGENT_POLICY_CHANGED';
      readonly projectName: string;
      readonly changedByName: string;
      readonly mode: ProjectAgentPolicyMode;
    }
  | { readonly kind: 'MENTIONED'; readonly authorName: string; readonly projectName: string; readonly excerpt: string }
  | { readonly kind: 'AGENT_FALLBACK_NO_GIT'; readonly projectName: string };

/** One notice to send to several people. */
export interface NotifyUsersCommand {
  /** The people told; repeats are told once. */
  readonly recipientIds: readonly UserId[];
  /** The project the notice concerns, when it concerns one. */
  readonly projectId: ProjectId | null;
  /** The record the notice links to. */
  readonly subject: { readonly type: string; readonly id: string };
  /** What the notice says. */
  readonly content: NotificationContent;
}

/** Longest a name is kept inside a notice. */
const NAME_MAX_LENGTH = 60;

/** Longest an excerpt is kept inside a notice. */
const EXCERPT_MAX_LENGTH = 120;

/** Control characters and direction overrides, which would make a notice read differently from what it holds. */
const UNSAFE = /[\p{Cc}\u202A-\u202E\u2066-\u2069]/gu;

/**
 * Makes a supplied string safe to show inside a sentence: no control characters or direction
 * overrides, whitespace collapsed, and shortened with an ellipsis.
 *
 * @param value - A name or excerpt someone supplied.
 * @param max - Its longest length in the notice.
 * @returns The plain text inserted.
 */
function plain(value: string, max: number): string {
  const text = value.replaceAll(UNSAFE, ' ').replaceAll(/\s+/gu, ' ').trim();
  const shown = text === '' ? '(unnamed)' : text;
  return shown.length <= max ? shown : `${shown.slice(0, max - 1).trimEnd()}…`;
}

const REVOKED_CAUSES: Readonly<Record<AgentRevokedCause, string>> = {
  RIGHTS_CHANGED: 'your rights changed',
  PASSWORD_CHANGED: 'your password was changed',
  PASSWORD_RESET: 'your password was reset',
  CODE_REUSE: 'one of its sign-in codes was used twice, so it may have leaked',
  REFRESH_REUSE: 'one of its refresh tokens was used twice, so it may have leaked',
  KEY_MISMATCH: 'one of its tokens was presented with the wrong key, so it may have leaked',
};

const PENDING_ACTIONS: Readonly<Record<PendingActionKind, string>> = {
  DELETE: 'delete a file',
  MOVE: 'move a file',
  OVERSIZE_EDIT: 'remove a large part of a file',
  BINARY_REPLACE: 'replace a binary file',
  PUSH: 'push to the remote',
  DIRECT_WRITE: 'change files',
};

const QUOTAS: Readonly<Record<AgentQuotaKind, (limit: number) => string>> = {
  edits: (limit) => `it used today's ${limit} changes`,
  open_suggestions: (limit) => `it reached ${limit} open suggestions in one project`,
  suggestions_per_proposal: (limit) => `it sent more than ${limit} suggestions in one proposal`,
};

const POLICY_MODES: Readonly<Record<ProjectAgentPolicyMode, string>> = {
  DISABLED: 'agents are not allowed',
  SUGGEST_ONLY: 'agents may only suggest',
  ALLOWED: 'agents are allowed',
};

/**
 * Builds a notice's sentence from its template.
 *
 * @param content - The kind and its values.
 * @returns The sentence, at most 300 characters.
 */
export function notificationText(content: NotificationContent): string {
  const name = (value: string): string => plain(value, NAME_MAX_LENGTH);
  const text = ((): string => {
    switch (content.kind) {
      case 'AGENT_PAUSED_QUOTA': {
        return `${name(content.agentName)} was paused: ${QUOTAS[content.quota](content.limit)}. It resumes when the day ends (UTC).`;
      }
      case 'AGENT_DISCONNECTED_BY_OWNER': {
        return `${name(content.ownerName)} disconnected ${name(content.agentName)} from ${name(content.projectName)}.`;
      }
      case 'AGENT_REVOKED': {
        return `${name(content.agentName)} lost access: ${REVOKED_CAUSES[content.cause]}.`;
      }
      case 'AGENT_IDLE_REVOKED': {
        return `${name(content.agentName)} lost access after ${content.idleDays} days without use.`;
      }
      case 'PROPOSAL_WAITING': {
        const count = content.suggestionCount === 1 ? '1 suggestion' : `${content.suggestionCount} suggestions`;
        return `${name(content.agentName)} proposed ${count} in ${name(content.projectName)}.`;
      }
      case 'PENDING_ACTION_WAITING': {
        return `${name(content.agentName)} asks to ${PENDING_ACTIONS[content.action]} in ${name(content.projectName)}.`;
      }
      case 'PROJECT_AGENT_POLICY_CHANGED': {
        return `${name(content.changedByName)} changed the agent policy of ${name(content.projectName)}: ${POLICY_MODES[content.mode]}.`;
      }
      case 'MENTIONED': {
        return `${name(content.authorName)} mentioned you in ${name(content.projectName)}: "${plain(content.excerpt, EXCERPT_MAX_LENGTH)}"`;
      }
      case 'AGENT_FALLBACK_NO_GIT': {
        return `${name(content.projectName)} has no git repository any more, so agents' direct edits are off and deletes and moves need approval.`;
      }
    }
  })();
  return plain(text, NOTIFICATION_TEXT_MAX_LENGTH);
}

/**
 * Puts one notice in several people's notification centres. The sentence is built here from a
 * template; nothing a caller passes becomes markup or a template.
 */
export class NotifyUsersUseCase {
  /**
   * @param notifications - Where notices are stored.
   * @param clock - The creation time of each notice.
   */
  constructor(
    private readonly notifications: NotificationRepository,
    private readonly clock: Clock,
  ) {}

  /**
   * Stores the notice once for each distinct recipient.
   *
   * @param command - The recipients, the project and subject, and what the notice says.
   * @returns How many people were notified.
   * @throws {ValidationError} If the subject is empty or longer than 64 characters.
   */
  async execute(command: NotifyUsersCommand): Promise<Result<number, DomainError>> {
    const text = notificationText(command.content);
    const createdAt = this.clock.now();
    const seen = new Set<string>();
    const notices: Notification[] = [];
    for (const userId of command.recipientIds) {
      if (seen.has(userId.value)) continue;
      seen.add(userId.value);
      notices.push(
        Notification.create({
          id: NotificationId.create(randomUUID()),
          userId,
          kind: command.content.kind,
          projectId: command.projectId,
          subjectType: command.subject.type,
          subjectId: command.subject.id,
          text,
          createdAt,
          readAt: null,
        }),
      );
    }
    if (notices.length > 0) await this.notifications.saveMany(notices);
    return { success: true, value: notices.length };
  }
}
