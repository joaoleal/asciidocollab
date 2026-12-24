/** @file Notification centre wire contracts. */
import { z } from 'zod';
import type { NotificationKind } from '@asciidocollab/primitives';

/** One entry of a person's notification centre. */
export interface NotificationDto {
  /** Notification id. */
  id: string;
  /** What happened. */
  kind: NotificationKind;
  /** Plain text shown as is; never markup. */
  text: string;
  /** Kind of record the notification is about, such as `AgentGrant`. */
  subjectType: string;
  /** Id of that record. */
  subjectId: string;
  /** Project it concerns, when one. */
  projectId: string | null;
  /** ISO creation time. */
  createdAt: string;
  /** ISO time it was read, or null while unread. */
  readAt: string | null;
}

/** One page of notifications with the unread count for the badge. */
export interface NotificationPageDto {
  /** Notifications, newest first. */
  notifications: NotificationDto[];
  /** Unread notifications in total. */
  unreadCount: number;
  /** Opaque cursor for the next page, or null at the end. */
  nextCursor: string | null;
}

/** Body of `POST /auth/me/notifications/read`: listed ids, or every notification. */
export const markNotificationsReadSchema = z.union([
  z.object({ ids: z.array(z.uuid()).min(1).max(200) }).strict(),
  z.object({ all: z.literal(true) }).strict(),
]);
/** A parsed mark-read request. */
export type MarkNotificationsReadInput = z.infer<typeof markNotificationsReadSchema>;
