"use client";

import * as React from "react";
import { cn } from "@/lib/utilities";
import { SCROLL_AREA_CLASS } from "./scroll-area";

/** Distance between the button and its panel, and the least distance to the window's edge, in px. */
const GAP = 6;

/** Where the panel goes: under its button, starting where the button does unless that leaves the window. */
function placeUnder(button: DOMRect, width: number): React.CSSProperties {
  const furthest = window.innerWidth - width - GAP;
  return {
    top: button.bottom + GAP,
    left: Math.max(GAP, Math.min(button.left, furthest)),
    maxHeight: Math.max(0, window.innerHeight - button.bottom - 2 * GAP),
  };
}

/** Props of a panel a button opens below itself. */
export interface AnchoredPanelProperties {
  /** The button that opened it (`opens="panel"`). The panel hangs on it, and gives the focus back to it. */
  anchor: React.RefObject<HTMLElement | null>;
  /** What the panel holds, for assistive tech. */
  label: string;
  /** Called when the person closes it: Escape, a press elsewhere, or moving the focus out of it. */
  onClose: () => void;
  /** The content; unlike a menu it may hold text and buttons of any kind. */
  children: React.ReactNode;
  "data-testid"?: string;
}

/**
 * A small panel under the button that opened it, for content a menu cannot hold. The page stays usable: a press or
 * a Tab elsewhere closes it. Render it only while it is open. Close it before opening a dialog from it, since it is
 * drawn above everything.
 */
export function AnchoredPanel({ anchor, label, onClose, children, "data-testid": testId }: AnchoredPanelProperties) {
  const panel = React.useRef<HTMLDivElement>(null);
  const [place, setPlace] = React.useState<React.CSSProperties>({});
  const close = React.useRef(onClose);
  close.current = onClose;

  React.useLayoutEffect(() => {
    const element = panel.current;
    if (element === null) return;
    // The top layer is the one place no ancestor can clip. jsdom has none.
    if ("showPopover" in element) element.showPopover();
    const update = () => {
      if (anchor.current !== null) setPlace(placeUnder(anchor.current.getBoundingClientRect(), element.offsetWidth));
    };
    update();
    element.focus();
    const onPress = (event: PointerEvent) => {
      const pressed = event.target;
      // The button toggles the panel itself.
      if (pressed instanceof Node && !element.contains(pressed) && anchor.current?.contains(pressed) !== true) close.current();
    };
    window.addEventListener("resize", update);
    document.addEventListener("pointerdown", onPress, true);
    return () => {
      window.removeEventListener("resize", update);
      document.removeEventListener("pointerdown", onPress, true);
    };
  }, [anchor]);

  return (
    <div
      ref={panel}
      role="dialog"
      aria-label={label}
      tabIndex={-1}
      popover="manual"
      data-testid={testId}
      style={place}
      onKeyDown={(event) => {
        if (event.key !== "Escape") return;
        event.preventDefault();
        event.stopPropagation();
        anchor.current?.focus();
        onClose();
      }}
      onBlur={(event) => {
        const next = event.relatedTarget;
        // Nothing takes the focus when the window itself loses it, or when a pressed button goes away.
        if (next !== null && !event.currentTarget.contains(next) && next !== anchor.current) onClose();
      }}
      className={cn(
        SCROLL_AREA_CLASS,
        "fixed m-0 w-96 max-w-[calc(100vw-1rem)] overflow-y-auto rounded-md border bg-popover p-0 text-sm text-popover-foreground shadow-md focus:outline-none"
      )}
    >
      {children}
    </div>
  );
}
