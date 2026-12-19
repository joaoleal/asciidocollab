"use client";

import type { LucideIcon } from "lucide-react";
import { AppDialog, type AppDialogTone } from "@/components/ui/app-dialog";
import { Button } from "@/components/ui/button";

interface ConfirmationDialogBaseProperties {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  icon: LucideIcon;
  title: string;
  description: string;
  confirmLabel?: string;
  cancelLabel?: string;
  onConfirm: () => void | Promise<void>;
  loading?: boolean;
  /** Why the last confirmation failed, shown above the buttons and announced when it appears. */
  error?: string | null;
}

/** A yes/no question; a warning or destructive one also has to say what can be lost. */
export type ConfirmationDialogProperties = ConfirmationDialogBaseProperties & AppDialogTone;

/** Renders a modal dialog that asks the user to confirm or cancel an action. */
export function ConfirmationDialog({
  open,
  onOpenChange,
  confirmLabel = "Confirm",
  cancelLabel = "Cancel",
  onConfirm,
  loading = false,
  ...shell
}: ConfirmationDialogProperties) {
  return (
    <AppDialog
      open={open}
      onOpenChange={onOpenChange}
      {...shell}
      footer={
        <>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabledReason={loading && "Wait until it is done"}>
            {cancelLabel}
          </Button>
          <Button
            variant={shell.tone === "destructive" ? "destructive" : "default"}
            onClick={() => void onConfirm()}
            busy={loading}
          >
            {loading ? "Loading…" : confirmLabel}
          </Button>
        </>
      }
    />
  );
}
