"use client";

import { FileCode2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { HtmlExportPhase } from "@/hooks/use-html-export";

/** Human-readable progress copy for each export phase, in pipeline order. */
const PHASE_LABELS: Record<HtmlExportPhase, string> = {
  rendering: "Rendering the document…",
  "diagrams-math": "Rendering diagrams and math…",
  assets: "Collecting images and fonts…",
  packaging: "Packaging the download…",
};

/** Shown while exporting before the first phase update lands. */
const COLD_START_LABEL = "Preparing your HTML…";

/** Idle call-to-action copy, also the stable accessible name for the trigger. */
const IDLE_LABEL = "Export to HTML";

/** Presentational contract for the export trigger; all behaviour is injected. */
export interface HtmlExportButtonProperties {
  /** Fired when the user requests an export. */
  onExport: () => void;
  /** Whether an export is currently in flight. */
  isExporting: boolean;
  /** The most recent export phase, when known, driving the progress copy. */
  phase?: HtmlExportPhase;
  /** Why nothing can be exported right now; disables the button and shows as its tooltip. */
  disabledReason?: string;
  /**
   * Header mode: below the `2xl` breakpoint the idle label collapses to the icon (named and
   * tooltipped "Export to HTML" at every width), and progress text is truncated with the full phase in its
   * tooltip, so a crowded header never overflows.
   */
  compact?: boolean;
}

/** A design-token-styled "Export to HTML" action with a phase spinner, mirroring the PDF trigger. */
export function HtmlExportButton({
  onExport,
  isExporting,
  phase,
  disabledReason,
  compact = false,
}: HtmlExportButtonProperties) {
  const progressLabel = phase ? PHASE_LABELS[phase] : COLD_START_LABEL;

  return (
    <Button
      variant="outline"
      size={compact ? "toolbar" : "form"}
      icon={<FileCode2 />}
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
