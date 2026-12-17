"use client";

import { useState } from "react";
import { Trash2 } from "lucide-react";
import { AppDialog } from "@/components/ui/app-dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { projectsApi } from "@/lib/api";

interface DeleteProjectButtonProperties {
  projectId: string;
  projectName: string;
  onDeleted: () => void;
}

/** Renders a button that opens a confirmation dialog requiring the user to type the project name before permanently deleting it. */
export function DeleteProjectButton({
  projectId,
  projectName,
  onDeleted,
}: DeleteProjectButtonProperties) {
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const confirmed = typed === projectName;

  const handleDelete = async () => {
    if (!confirmed) return;
    setLoading(true);
    setError(null);
    try {
      await projectsApi.delete(projectId);
      onDeleted();
    } catch (caughtError) {
      setError(caughtError instanceof Error ? caughtError.message : "Failed to delete project");
      setLoading(false);
    }
  };

  const handleOpenChange = (isOpen: boolean) => {
    if (!isOpen) { setTyped(""); setError(null); }
    setOpen(isOpen);
  };

  return (
    <>
      <Button variant="destructive" icon={<Trash2 />} opens="dialog" onClick={() => setOpen(true)}>
        Delete Project
      </Button>
      <AppDialog
        open={open}
        onOpenChange={handleOpenChange}
        icon={Trash2}
        tone="destructive"
        risk="All project data, members and files are deleted. This is permanent and cannot be undone."
        title="Delete Project"
        description={`Deletes ${projectName} for everyone who works on it.`}
        error={error}
        footer={
          <>
            <Button variant="outline" onClick={() => handleOpenChange(false)} disabledReason={loading && "Deleting…"}>
              Cancel
            </Button>
            <Button
              variant="destructive"
              onClick={() => void handleDelete()}
              busy={loading}
              disabledReason={!confirmed && "Type the project's name to confirm first"}
            >
              {loading ? "Deleting…" : "Delete Project"}
            </Button>
          </>
        }
      >
        <div className="space-y-2">
          <Label htmlFor="confirm-name">
            Type <strong>{projectName}</strong> to confirm:
          </Label>
          <Input
            id="confirm-name"
            value={typed}
            onChange={(event) => setTyped(event.target.value)}
            placeholder={projectName}
            autoComplete="off"
          />
        </div>
      </AppDialog>
    </>
  );
}
