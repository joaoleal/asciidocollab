"use client";

import * as React from "react";
import { cn } from "@/lib/utilities";
import { Tooltip } from "./tooltip";

/** A press target made of content rather than a label. */
export interface PressableProperties extends Omit<React.ButtonHTMLAttributes<HTMLButtonElement>, "title"> {
  // Shown on hover and keyboard focus, for content that is cut off or only a picture.
  tooltip?: string;
  title?: never;
}

/**
 * Content that can be pressed as a whole: a list row, a card, a picture tile, the header of a section
 * that folds. It looks like the content it holds. Anything that should look like a button is a
 * `Button`, an `IconButton` or a `SegmentedControl`, never this.
 */
export const Pressable = React.forwardRef<HTMLButtonElement, PressableProperties>(
  ({ className, tooltip, type = "button", ...properties }, reference) => (
    <Tooltip content={tooltip}>
      <button
        ref={reference}
        type={type}
        className={cn(
          "text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50",
          className
        )}
        {...properties}
      />
    </Tooltip>
  )
);
Pressable.displayName = "Pressable";
