"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";

/** Props of a text shown for copying. */
interface CopyableTextProperties {
  /** What the text is, in lower case: it completes "Copy …" on the button. */
  what: string;
  /** Exactly what is shown and copied. */
  text: string;
}

/**
 * A command, address or file content the person pastes elsewhere, shown exactly and with a button that copies it.
 */
export function CopyableText({ what, text }: CopyableTextProperties) {
  const [outcome, setOutcome] = useState<"idle" | "copied" | "failed">("idle");
  const words = { idle: `Copy ${what}`, copied: "Copied", failed: "Copying failed, try again" };

  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setOutcome("copied");
    } catch {
      setOutcome("failed");
    }
  }

  return (
    <div className="flex flex-wrap items-start gap-2">
      <pre className="min-w-0 max-w-full overflow-auto whitespace-pre-wrap break-all rounded bg-muted px-2 py-1 font-mono text-xs">{text}</pre>
      <Button size="compact" variant="outline" onClick={() => void copy()}>
        {words[outcome]}
      </Button>
    </div>
  );
}
