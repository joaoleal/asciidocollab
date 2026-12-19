"use client";

import { useEffect, useState, useTransition } from "react";
import { UserMinus } from "lucide-react";
import { AppDialog } from "@/components/ui/app-dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { adminApi, type AdminUser, ApiError } from "@/lib/api";

interface RemoveTarget {
  user: AdminUser;
  /** The projects the removal hands to the viewer, or null when they could not be read. */
  preview: Array<{ id: string; name: string }> | null;
}

/** Shown on the actions held back while another one is being saved. */
const SAVING = "Saving the last change…";

/** Admin page component for managing users, invitations, and open-registration settings. */
export function UsersClient() {
  const [users, setUsers] = useState<AdminUser[]>([]);
  const [inviteEmail, setInviteEmail] = useState("");
  const [inviteMessage, setInviteMessage] = useState<{ /** Whether the invite action succeeded or failed. */
  type: "success" | "error"; /** Human-readable feedback message. */
  text: string } | null>(null);
  const [removeTarget, setRemoveTarget] = useState<RemoveTarget | null>(null);
  const [openRegistration, setOpenRegistration] = useState(false);
  const [isPending, startTransition] = useTransition();

  useEffect(() => {
    adminApi.getAdminUsers().then((d) => setUsers(d.users)).catch(() => {});
    adminApi.getAdminSettings().then((s) => setOpenRegistration(s.openRegistration)).catch(() => {});
  }, []);

  function handleInvite(event: React.SyntheticEvent<HTMLFormElement>) {
    event.preventDefault();
    setInviteMessage(null);
    startTransition(async () => {
      try {
        await adminApi.inviteUser(inviteEmail);
        setInviteMessage({ type: "success", text: `Invitation sent to ${inviteEmail}` });
        setInviteEmail("");
      } catch (error) {
        const code = error instanceof ApiError ? error.code : "UNKNOWN";
        let text = "Failed to send invitation.";
        if (code === "DUPLICATE_EMAIL") text = "Email already registered.";
        else if (code === "INVITATION_ALREADY_PENDING") text = "Pending invitation exists.";
        else if (error instanceof ApiError) text = error.message;
        setInviteMessage({ type: "error", text });
      }
    });
  }

  function toggleAdmin(user: AdminUser) {
    startTransition(async () => {
      try {
        await adminApi.setAdminStatus(user.id, !user.isAdmin);
        setUsers((previous) => previous.map((u) => u.id === user.id ? { ...u, isAdmin: !u.isAdmin } : u));
      } catch (error) {
        alert(error instanceof ApiError ? error.message : "Failed to update admin status");
      }
    });
  }

  async function openRemoveDialog(user: AdminUser) {
    // A failed read is shown as such: an empty list would read as "nothing is affected".
    const preview = await adminApi.getUserRemovalPreview(user.id).catch(() => null);
    setRemoveTarget({ user, preview: preview === null ? null : preview.projectsToTransfer });
  }

  function confirmRemove() {
    if (!removeTarget) return;
    startTransition(async () => {
      try {
        await adminApi.removeUser(removeTarget.user.id);
        setUsers((previous) => previous.filter((u) => u.id !== removeTarget.user.id));
        setRemoveTarget(null);
      } catch (error) {
        alert(error instanceof ApiError ? error.message : "Failed to remove user");
      }
    });
  }

  function toggleOpenRegistration() {
    startTransition(async () => {
      const updated = await adminApi.updateAdminSettings({ openRegistration: !openRegistration }).catch(() => null);
      if (updated) setOpenRegistration(updated.openRegistration);
    });
  }

  return (
    <div className="space-y-8">
      <h2 className="text-xl font-semibold">User Management</h2>

      <div className="rounded-lg border p-4 flex items-center justify-between">
        <div>
          <p className="font-medium">Open Registration</p>
          <p className="text-sm text-muted-foreground">Allow anyone to self-register</p>
        </div>
        <Button variant={openRegistration ? "default" : "outline"} onClick={toggleOpenRegistration} busy={isPending}>
          {openRegistration ? "Enabled — click to disable" : "Disabled — click to enable"}
        </Button>
      </div>

      <div className="rounded-lg border p-6 space-y-4">
        <h3 className="text-lg font-medium">Invite User</h3>
        <form onSubmit={handleInvite} className="flex gap-2 items-end">
          <div className="flex-1 space-y-1">
            <Label htmlFor="inviteEmail">Email address</Label>
            <Input id="inviteEmail" type="email" value={inviteEmail} onChange={(event) => setInviteEmail(event.target.value)} placeholder="user@example.com" required />
          </div>
          <Button type="submit" busy={isPending} disabledReason={!inviteEmail && "Enter an email address first"}>
            {isPending ? "Sending…" : "Send Invitation"}
          </Button>
        </form>
        {inviteMessage && (
          <p role="alert" className={`text-sm ${inviteMessage.type === "success" ? "text-[hsl(var(--success))]" : "text-destructive"}`}>
            {inviteMessage.text}
          </p>
        )}
      </div>

      <div className="rounded-lg border overflow-hidden">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b bg-muted/50">
              <th className="px-4 py-3 text-left">User</th>
              <th className="px-4 py-3 text-left">Badges</th>
              <th className="px-4 py-3 text-right">Actions</th>
            </tr>
          </thead>
          <tbody>
            {users.map((user) => (
              <tr key={user.id} className="border-b last:border-0">
                <td className="px-4 py-3">
                  <div className="font-medium">{user.displayName}</div>
                  <div className="text-muted-foreground">{user.email}</div>
                </td>
                <td className="px-4 py-3">
                  <div className="flex gap-1 flex-wrap">
                    {user.isAdmin && <span className="rounded px-1 text-xs bg-[hsl(var(--info-bg))] text-[hsl(var(--info))]">Admin</span>}
                    {user.emailVerified ? (
                      <span className="rounded px-1 text-xs bg-[hsl(var(--success-bg))] text-[hsl(var(--success))]">Verified</span>
                    ) : (
                      <span className="rounded px-1 text-xs bg-[hsl(var(--warning-bg))] text-[hsl(var(--warning))]">Unverified</span>
                    )}
                  </div>
                </td>
                <td className="px-4 py-3">
                  <div className="flex gap-2 justify-end">
                    <Button size="toolbar" variant="outline" onClick={() => toggleAdmin(user)} disabledReason={isPending && SAVING}>
                      {user.isAdmin ? "Remove Admin" : "Make Admin"}
                    </Button>
                    <Button size="toolbar" variant="destructive" opens="dialog" onClick={() => void openRemoveDialog(user)} disabledReason={isPending && SAVING}>
                      Remove
                    </Button>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {removeTarget && (
        <AppDialog
          open
          onOpenChange={(open) => { if (!open) setRemoveTarget(null); }}
          icon={UserMinus}
          tone="destructive"
          risk="The account is deleted. This action cannot be undone."
          title={`Remove ${removeTarget.user.displayName}?`}
          description="They can no longer sign in."
          error={removeTarget.preview === null ? "The projects this would transfer to you could not be loaded, so nothing can be removed yet. Close this and try again." : null}
          footer={
            <>
              <Button variant="outline" onClick={() => setRemoveTarget(null)}>Cancel</Button>
              <Button
                variant="destructive"
                onClick={confirmRemove}
                busy={isPending}
                disabledReason={removeTarget.preview === null && "The list of affected projects could not be loaded"}
              >
                Remove
              </Button>
            </>
          }
        >
          {removeTarget.preview !== null && removeTarget.preview.length > 0 && (
            <div className="space-y-1 text-sm">
              <p>These projects will be transferred to you:</p>
              <ul className="list-disc pl-4">
                {removeTarget.preview.map((p) => <li key={p.id}>{p.name}</li>)}
              </ul>
            </div>
          )}
        </AppDialog>
      )}
    </div>
  );
}
