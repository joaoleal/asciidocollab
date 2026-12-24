"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { Bell } from "lucide-react";
import type { NotificationDto } from "@asciidocollab/shared";
import { Button } from "@/components/ui/button";
import { AppDialog } from "@/components/ui/app-dialog";
import { useFileTreeEvents } from "@/hooks/use-file-tree-events";
import { notificationsApi } from "@/lib/api/notifications";

/** The kinds about one of the person's own agents, acted on in the account's Connected agents section. */
const OWN_AGENT_KINDS = new Set<NotificationDto["kind"]>(["AGENT_PAUSED_QUOTA", "AGENT_DISCONNECTED_BY_OWNER", "AGENT_REVOKED", "AGENT_IDLE_REVOKED"]);

/** Matches a project page's path and captures the project id; `/dashboard/projects/new` names no project. */
const PROJECT_PATH = /^\/dashboard\/projects\/([\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12})(?:\/|$)/i;

/**
 * Says where a notice is acted on.
 *
 * @param notice - Its kind and project, which decide the page.
 * @returns The app path its link opens.
 */
export function notificationHref(notice: Pick<NotificationDto, "kind" | "projectId">): string {
  if (OWN_AGENT_KINDS.has(notice.kind)) return "/dashboard/account?section=agents";
  if (notice.projectId === null) return "/dashboard";
  const project = `/dashboard/projects/${encodeURIComponent(notice.projectId)}`;
  return notice.kind === "AGENT_FALLBACK_NO_GIT" ? `${project}/settings?section=agents` : project;
}

/**
 * Turns a failed request into a sentence for the centre.
 *
 * @param error - What the request threw.
 * @param what - What was being done.
 * @returns A sentence naming what failed, with the reason when there is one.
 */
function failureMessage(error: unknown, what: string): string {
  return error instanceof Error && error.message !== "" ? `Could not ${what}: ${error.message}` : `Could not ${what}.`;
}

/**
 * Reads the centre again on the open project's agent events.
 *
 * @param props - The open project and what to call.
 * @param props.projectId - The project whose event stream is followed.
 * @param props.onChange - Reads the centre again.
 * @returns Nothing; it only subscribes.
 */
function ProjectEventsFollower({ projectId, onChange }: { projectId: string; onChange: () => void }) {
  useFileTreeEvents(projectId, { onAgentWorkChanged: onChange, onAgentPolicyChanged: onChange });
  return null;
}

/**
 * The header's notification centre: a button with the unread count that opens the person's notices,
 * each linking to where it is acted on, with mark read and mark all read. It reads again when the
 * window regains focus and, inside a project, when that project's agents act or its policy changes.
 *
 * @returns The button and its dialog.
 */
export function NotificationCentre() {
  const pathname = usePathname();
  const projectId = PROJECT_PATH.exec(pathname ?? "")?.[1] ?? null;
  const [open, setOpen] = useState(false);
  const [notices, setNotices] = useState<NotificationDto[]>([]);
  // Null until the server has said how many, and after it failed to.
  const [unread, setUnread] = useState<number | null>(null);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [marking, setMarking] = useState(false);

  // Only the latest request's answer is shown: a list read again must not get an older list's next page.
  const latestRequest = useRef(0);

  const load = useCallback(async (cursor: string | null) => {
    const request = ++latestRequest.current;
    setLoading(true);
    setError(null);
    try {
      const page = await notificationsApi.list(cursor);
      if (request !== latestRequest.current) return;
      setNotices((current) => (cursor === null ? page.notifications : [...current, ...page.notifications]));
      setUnread(page.unreadCount);
      setNextCursor(page.nextCursor);
    } catch (error_) {
      if (request !== latestRequest.current) return;
      setError(failureMessage(error_, "load your notifications"));
      if (cursor === null) setUnread(null);
    } finally {
      if (request === latestRequest.current) setLoading(false);
    }
  }, []);

  const reload = useCallback(() => void load(null), [load]);

  useEffect(() => {
    reload();
    globalThis.addEventListener("focus", reload);
    return () => globalThis.removeEventListener("focus", reload);
  }, [reload]);

  async function markRead(ids: string[] | "all") {
    setMarking(true);
    setError(null);
    try {
      const outcome = await notificationsApi.markRead(ids === "all" ? { all: true } : { ids });
      const now = new Date().toISOString();
      setNotices((current) =>
        current.map((notice) => (ids === "all" || ids.includes(notice.id) ? { ...notice, readAt: notice.readAt ?? now } : notice)),
      );
      setUnread(outcome.unreadCount);
    } catch (error_) {
      setError(failureMessage(error_, "mark them read"));
    } finally {
      setMarking(false);
    }
  }

  let label = "Notifications";
  let summary = "What happened with your agents and projects.";
  let markAllReason: string | null = "Your notifications are not loaded";
  if (unread !== null) {
    label = unread === 0 ? "Notifications, no unread" : `Notifications, ${unread} unread`;
    summary = unread === 0 ? "Nothing unread." : `${unread} unread.`;
    markAllReason = unread === 0 ? "Nothing is unread" : null;
  }
  const bell =
    unread === null || unread === 0 ? (
      <Bell />
    ) : (
      <span className="inline-flex items-center gap-1.5">
        <Bell />
        {unread}
      </span>
    );

  return (
    <>
      {projectId !== null && <ProjectEventsFollower projectId={projectId} onChange={reload} />}
      <Button variant="ghost" size="toolbar" icon={bell} opens="dialog" aria-label={label} tooltip={label} onClick={() => setOpen(true)}>
        {null}
      </Button>
      <AppDialog
        open={open}
        onOpenChange={setOpen}
        icon={Bell}
        title="Notifications"
        description={summary}
        size="md"
        dismissal="escape-or-outside"
        error={error}
        footer={
          <>
            {nextCursor !== null && (
              <Button variant="outline" busy={loading} onClick={() => void load(nextCursor)}>
                Show older
              </Button>
            )}
            <Button
              variant="outline"
              busy={marking}
              disabledReason={markAllReason}
              onClick={() => void markRead("all")}
            >
              Mark all read
            </Button>
          </>
        }
      >
        {loading && notices.length === 0 && <p className="text-sm text-muted-foreground">Loading your notifications…</p>}
        {!loading && notices.length === 0 && error === null && <p className="text-sm text-muted-foreground">No notifications.</p>}
        <ul className="space-y-2" aria-label="Notifications">
          {notices.map((notice) => (
            <li key={notice.id} className="flex items-start gap-2 rounded-md border p-3 text-sm">
              <div className="min-w-0 flex-1 space-y-1">
                <Link href={notificationHref(notice)} className="underline-offset-2 hover:underline" onClick={() => setOpen(false)}>
                  {notice.text}
                </Link>
                <p className="text-xs text-muted-foreground">
                  {notice.readAt === null && <span className="mr-2 font-semibold text-foreground">Unread</span>}
                  {new Date(notice.createdAt).toLocaleString()}
                </p>
              </div>
              {notice.readAt === null && (
                <Button size="compact" variant="outline" busy={marking} onClick={() => void markRead([notice.id])}>
                  Mark read
                </Button>
              )}
            </li>
          ))}
        </ul>
      </AppDialog>
    </>
  );
}
