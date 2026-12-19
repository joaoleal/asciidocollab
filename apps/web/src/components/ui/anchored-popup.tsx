"use client";

import * as React from "react";
import { cn } from "@/lib/utilities";
import { SCROLL_AREA_CLASS } from "./scroll-area";

/** Distance between the field and its pop-up, and the least distance to the window's edge, in px. */
const GAP = 4;
/** The tallest a pop-up gets, in px; longer content scrolls. */
const MAX_HEIGHT = 240;

/** Where a pop-up goes: under its field, or above it when there is more room there. */
function placeAt(field: DOMRect, contentHeight: number): React.CSSProperties {
  const below = window.innerHeight - field.bottom - 2 * GAP;
  const above = field.top - 2 * GAP;
  const wanted = Math.min(contentHeight, MAX_HEIGHT);
  const goesAbove = below < wanted && above > below;
  return {
    left: field.left,
    right: "auto",
    width: field.width,
    maxHeight: Math.min(MAX_HEIGHT, Math.max(goesAbove ? above : below, 0)),
    ...(goesAbove ? { top: "auto", bottom: window.innerHeight - field.top + GAP } : { top: field.bottom + GAP, bottom: "auto" }),
  };
}

/** The field a pop-up belongs to, plus what a list element takes. */
export interface AnchoredPopupProperties extends Omit<React.HTMLAttributes<HTMLUListElement>, "style" | "popover"> {
  /** The field the pop-up hangs on. It follows the field when something scrolls or resizes. */
  anchor: React.RefObject<HTMLElement | null>;
}

/**
 * The list a text field opens, such as the matches of a search. It is drawn above the whole page, so a
 * dialog or scrolling panel around the field never cuts it off or grows a scrollbar for it. Render it
 * only while it is open; focus stays in the field.
 *
 * @param properties - The field to hang on, and the list's own attributes and items.
 * @returns The list, as wide as its field.
 */
export function AnchoredPopup({ anchor, className, ...properties }: AnchoredPopupProperties) {
  const list = React.useRef<HTMLUListElement>(null);
  const [place, setPlace] = React.useState<React.CSSProperties>({});

  React.useLayoutEffect(() => {
    const element = list.current;
    // The top layer is the one place no ancestor can clip. jsdom has none.
    if (element !== null && "showPopover" in element) element.showPopover();
    const update = () => {
      if (anchor.current === null || element === null) return;
      setPlace(placeAt(anchor.current.getBoundingClientRect(), element.scrollHeight));
    };
    const followScroll = (event: Event) => {
      if (event.target !== element) update();
    };
    update();
    const resized = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(update);
    if (anchor.current !== null) resized?.observe(anchor.current);
    window.addEventListener("resize", update);
    document.addEventListener("scroll", followScroll, true);
    return () => {
      resized?.disconnect();
      window.removeEventListener("resize", update);
      document.removeEventListener("scroll", followScroll, true);
    };
  }, [anchor]);

  return (
    <ul
      ref={list}
      popover="manual"
      style={place}
      className={cn(
        SCROLL_AREA_CLASS,
        "fixed m-0 overflow-y-auto rounded-md border border-input bg-popover p-0 py-1 text-sm text-popover-foreground shadow-md",
        className,
      )}
      {...properties}
    />
  );
}
