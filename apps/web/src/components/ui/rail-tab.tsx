"use client";

import * as React from "react";
import { cn } from "@/lib/utilities";
import { Tooltip } from "./tooltip";

/** One view of a side panel's vertical icon rail. */
export interface RailTabProperties
  extends Omit<React.ButtonHTMLAttributes<HTMLButtonElement>, "className" | "style" | "title" | "children"> {
  // The view's name, also its tooltip.
  label: string;
  icon: React.ReactElement;
  active: boolean;
  // The side of the screen the rail is on; decides where the accent bar and tooltip go.
  side: "left" | "right";
  // Shown on the icon's corner.
  badge?: React.ReactNode;
}

/** An icon tab of the editor's side rails, with the accent bar that marks the open view. */
export const RailTab = React.forwardRef<HTMLButtonElement, RailTabProperties>(
  ({ label, icon, active, side, badge, ...properties }, reference) => (
    <Tooltip content={label} side={side === "left" ? "right" : "left"}>
      <button
        ref={reference}
        type="button"
        role="tab"
        aria-selected={active}
        aria-label={label}
        aria-describedby={undefined}
        {...properties}
        className={cn(
          "relative flex h-9 w-9 items-center justify-center rounded-md transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring [&_svg]:h-4 [&_svg]:w-4",
          active ? "bg-primary/10 text-primary" : "text-muted-foreground hover:bg-accent hover:text-foreground"
        )}
      >
        {active && (
          <span
            className={cn("absolute bottom-1 top-1 w-0.5 rounded-full bg-primary", side === "left" ? "left-0" : "right-0")}
            aria-hidden="true"
          />
        )}
        <span aria-hidden="true" className="inline-flex">
          {icon}
        </span>
        {badge}
      </button>
    </Tooltip>
  )
);
RailTab.displayName = "RailTab";
