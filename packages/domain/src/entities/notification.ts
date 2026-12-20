import { isNotificationKind } from '@asciidocollab/primitives';
import type { NotificationKind } from '@asciidocollab/primitives';
import { ValidationError } from '../errors/common/validation-error';
import { NotificationId } from '../value-objects/ids/notification-id';
import { ProjectId } from '../value-objects/ids/project-id';
import { UserId } from '../value-objects/ids/user-id';
import { hasUnsafeCharacters } from '../value-objects/agent/plain-text';

/** Longest notification text, in characters. */
export const NOTIFICATION_TEXT_MAX_LENGTH = 300;

/** Longest subject type or subject id, in characters. */
const SUBJECT_MAX_LENGTH = 64;

/** The fields a notification is created or loaded from; the kind arrives unchecked. */
export interface NotificationData {
  /** Identifier of the notice. */
  readonly id: NotificationId;
  /** The person told. */
  readonly userId: UserId;
  /** What the notice is about. */
  readonly kind: string;
  /** The project it concerns, when it concerns one. */
  readonly projectId: ProjectId | null;
  /** The kind of record the notice links to, such as `AgentGrant` or `Proposal`. */
  readonly subjectType: string;
  /** The id of that record. */
  readonly subjectId: string;
  /** The sentence shown, built from a server-side template. */
  readonly text: string;
  /** When it was created. */
  readonly createdAt: Date;
  /** When the person read it; null while unread. */
  readonly readAt: Date | null;
}

/**
 * One notice in a person's notification centre. Its text is built on the server from a template;
 * anything an agent supplied is inside it as plain text. Instances are immutable.
 *
 * @invariant `text` is 1 to 300 characters with no control character or direction override.
 * @invariant `subjectType` and `subjectId` are 1 to 64 characters.
 * @invariant `readAt`, when set, is not before `createdAt`.
 */
export class Notification {
  private constructor(
    /** Identifier of the notice. */
    public readonly id: NotificationId,
    /** The person told. */
    public readonly userId: UserId,
    /** What the notice is about. */
    public readonly kind: NotificationKind,
    /** The project it concerns, or null. */
    public readonly projectId: ProjectId | null,
    /** The kind of record the notice links to. */
    public readonly subjectType: string,
    /** The id of that record. */
    public readonly subjectId: string,
    /** The sentence shown. */
    public readonly text: string,
    /** When it was created. */
    public readonly createdAt: Date,
    /** When the person read it, or null. */
    public readonly readAt: Date | null,
  ) {}

  /**
   * Validates the fields and builds a notice, both for a new one and when loading a stored one.
   *
   * @param data - The notice's fields.
   * @returns The validated notice.
   * @throws {ValidationError} If any field breaks an invariant listed on the class.
   */
  static create(data: NotificationData): Notification {
    if (!isNotificationKind(data.kind)) throw new ValidationError(`Unknown notification kind: ${data.kind}`);
    if (data.text.length === 0 || data.text.length > NOTIFICATION_TEXT_MAX_LENGTH || hasUnsafeCharacters(data.text)) {
      throw new ValidationError('A notification text is 1 to 300 characters of plain text');
    }
    for (const value of [data.subjectType, data.subjectId]) {
      if (value.length === 0 || value.length > SUBJECT_MAX_LENGTH) {
        throw new ValidationError('A notification subject is 1 to 64 characters');
      }
    }
    if (data.readAt !== null && data.readAt.getTime() < data.createdAt.getTime()) {
      throw new ValidationError('A notification cannot be read before it was created');
    }
    return new Notification(
      data.id,
      data.userId,
      data.kind,
      data.projectId,
      data.subjectType,
      data.subjectId,
      data.text,
      new Date(data.createdAt),
      data.readAt === null ? null : new Date(data.readAt),
    );
  }

  /**
   * Tells whether the person has not read the notice yet.
   *
   * @returns True while `readAt` is null.
   */
  isUnread(): boolean {
    return this.readAt === null;
  }
}
