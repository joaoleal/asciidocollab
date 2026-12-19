"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Select, type SelectOption } from "@/components/ui/select";
import { UserSearchCombobox } from "@/components/user-search-combobox";
import { membersApi, ProjectMember, ProjectMemberRole, UserSearchResult } from "@/lib/api";

const ROLE_OPTIONS: readonly SelectOption<ProjectMemberRole>[] = [
  { value: "viewer", label: "Viewer" },
  { value: "editor", label: "Editor" },
  { value: "owner", label: "Owner" },
];

interface InviteMemberFormProperties {
  projectId: string;
  onSuccess?: (member: ProjectMember) => void;
}

/** Renders a form for searching and inviting a user to a project with a selected role. */
export function InviteMemberForm({ projectId, onSuccess }: InviteMemberFormProperties) {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selectedUser, setSelectedUser] = useState<UserSearchResult | null>(null);
  const [role, setRole] = useState<ProjectMemberRole>("viewer");

  const handleSubmit = async (event: React.SyntheticEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!selectedUser) return;
    setLoading(true);
    setError(null);

    try {
      const response = await membersApi.invite(projectId, {
        email: selectedUser.email,
        role,
      });
      onSuccess?.(response.data);
      setSelectedUser(null);
      setRole("viewer");
    } catch (caughtError) {
      setError(caughtError instanceof Error ? caughtError.message : "Failed to invite member");
    } finally {
      setLoading(false);
    }
  };

  return (
    <form onSubmit={handleSubmit} className="space-y-4">
      {error && (
        <div className="p-3 text-sm text-destructive bg-destructive/10 rounded-md">{error}</div>
      )}

      <div className="space-y-2">
        <Label htmlFor="user-search">Search User *</Label>
        <UserSearchCombobox
          projectId={projectId}
          value={selectedUser}
          onChange={setSelectedUser}
          placeholder="Search by name or email…"
          disabled={loading}
        />
      </div>

      <div className="space-y-2">
        <Label htmlFor="invite-role">Role *</Label>
        <Select id="invite-role" options={ROLE_OPTIONS} value={role} onChange={setRole} />
      </div>

      <Button type="submit" busy={loading} disabledReason={!selectedUser && "Pick a person first"}>
        {loading ? "Adding…" : "Add Member"}
      </Button>
    </form>
  );
}
