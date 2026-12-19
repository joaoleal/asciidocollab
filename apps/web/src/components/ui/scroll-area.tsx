import * as React from "react";
import { cn } from "@/lib/utilities";

/**
 * Gives a native scroll container a scrollbar that stays drawn whenever its content overflows (styled
 * in `globals.css`). Put it on the element that has the overflow; scrolling stays native, so windowed
 * lists keep working.
 */
export const SCROLL_AREA_CLASS = "scroll-area";

/** A box that scrolls vertically, with a scrollbar that never hides. */
export const ScrollArea = React.forwardRef<HTMLDivElement, React.HTMLAttributes<HTMLDivElement>>(
  ({ className, ...properties }, reference) => (
    <div ref={reference} className={cn(SCROLL_AREA_CLASS, "min-h-0 overflow-y-auto", className)} {...properties} />
  )
);
ScrollArea.displayName = "ScrollArea";
