"use client";

import { FileDown } from "lucide-react";
import type { RenderPhase } from "@asciidocollab/asciidoc-pdf";
import { Button } from "@/components/ui/button";

/** Human-readable progress copy for each render phase, in pipeline order. */
const PHASE_LABELS: Record<RenderPhase, string> = {
  "vm-init": "Starting the PDF engine…",
  preprocessing: "Preparing the document…",
  citations: "Resolving citations…",
  "diagrams-math": "Rendering diagrams and math…",
  converting: "Generating the PDF…",
  optimizing: "Optimising the PDF…",
  done: "Finishing up…",
};

/** Shown while exporting before the first phase update lands (VM cold start). */
const COLD_START_LABEL = "Preparing your PDF…";

/** Idle call-to-action copy, also the stable accessible name for the trigger. */
const IDLE_LABEL = "Export to PDF";

/** Presentational contract for the export trigger; all behaviour is injected. */
export interface PdfExportButtonProperties {
  /** Fired when the user requests an export. */
  onExport: () => void;
  /** Whether a render is currently in flight. */
  isExporting: boolean;
  /** The most recent render phase, when known, driving the progress copy. */
  phase?: RenderPhase;
  /** Why nothing can be exported right now; disables the button and shows as its tooltip. */
  disabledReason?: string;
  /**
   * Header mode: below the `2xl` breakpoint the idle label collapses to the icon (named and
   * tooltipped "Export to PDF" at every width), and progress text is truncated with the full phase in its
   * tooltip, so a crowded header never overflows.
   */
  compact?: boolean;
}

/** A design-token-styled "Export to PDF" action with a cold-start/phase spinner. */
export function PdfExportButton({
  onExport,
  isExporting,
  phase,
  disabledReason,
  compact = false,
}: PdfExportButtonProperties) {
  const progressLabel = phase ? PHASE_LABELS[phase] : COLD_START_LABEL;

  return (
    <Button
      variant="outline"
      size={compact ? "toolbar" : "form"}
      icon={<FileDown />}
      collapsible={compact && !isExporting}
      busy={isExporting}
      disabledReason={disabledReason}
      tooltip={isExporting ? progressLabel : undefined}
      onClick={onExport}
    >
      {isExporting ? (
        <span role="status" className={compact ? "block max-w-[9rem] truncate" : undefined}>
          {progressLabel}
        </span>
      ) : (
        IDLE_LABEL
      )}
    </Button>
  );
}
