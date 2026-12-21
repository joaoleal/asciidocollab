"use client";

import * as React from "react";
import { cn } from "@/lib/utilities";

/**
 * Controls that take typed text, where the arrows, Home and End move the caret rather than the toolbar's focus. The
 * arrows cannot leave such a field, so a toolbar holds at most one, as its last control; a number is a `Stepper`.
 */
const TEXT_ENTRY = "textarea, input:not([type='button'], [type='checkbox'], [type='radio'], [type='submit'], [type='reset'])";

/** The controls a toolbar roves between. */
const ITEM_SELECTOR = "button, input, select, textarea, a[href], [role='combobox'], [role='spinbutton']";

/** Settings of a row of controls that is one Tab stop. */
export interface ToolbarProperties {
  /** The toolbar's accessible name, unless `labelledBy` names it. */
  label?: string;
  /** The id of the element that names the toolbar. */
  labelledBy?: string;
  children: React.ReactNode;
  /** Layout of the row; the roving behaviour is not configurable. */
  className?: string;
  "data-testid"?: string;
}

/** Every control of the toolbar in document order, leaving out those under an `inert` subtree. */
function itemsOf(container: HTMLElement): HTMLElement[] {
  return [...container.querySelectorAll<HTMLElement>(ITEM_SELECTOR)].filter((item) => item.closest("[inert]") === null);
}

/**
 * A `role="toolbar"` row that is one Tab stop: ArrowLeft/ArrowRight (wrapping), Home and End move focus across its
 * controls in document order.
 *
 * One keydown listener on the container serves every control, including unavailable buttons, which drop their own key
 * handlers. The container re-applies the Tab order whenever its contents change and whenever focus enters, so a control
 * mounted later never adds a Tab stop. Keys from outside its DOM (React bubbles events out of portaled menus) are
 * ignored, so arrows inside an open menu stay in the menu. ArrowUp/ArrowDown are left to the focused control.
 */
export const Toolbar = React.forwardRef<HTMLDivElement, ToolbarProperties>(
  ({ label, labelledBy, children, className, "data-testid": testId }, forwardedReference) => {
    const container = React.useRef<HTMLDivElement | null>(null);
    const current = React.useRef<HTMLElement | null>(null);

    const applyTabOrder = React.useCallback(() => {
      const element = container.current;
      if (element === null) return;
      const items = itemsOf(element);
      if (current.current === null || !items.includes(current.current)) {
        current.current = items.find((item) => item.getAttribute("aria-selected") === "true") ?? items[0] ?? null;
      }
      for (const item of items) {
        const tabIndex = item === current.current ? 0 : -1;
        if (item.tabIndex !== tabIndex) item.tabIndex = tabIndex;
      }
    }, []);

    React.useLayoutEffect(() => {
      const element = container.current;
      if (element === null) return;
      applyTabOrder();
      const observer = new MutationObserver(applyTabOrder);
      observer.observe(element, { childList: true, subtree: true, attributes: true, attributeFilter: ["aria-selected", "inert"] });
      return () => observer.disconnect();
    }, [applyTabOrder]);

    const setReference = React.useCallback(
      (element: HTMLDivElement | null) => {
        container.current = element;
        if (typeof forwardedReference === "function") forwardedReference(element);
        else if (forwardedReference !== null) forwardedReference.current = element;
      },
      [forwardedReference]
    );

    const onFocus = (event: React.FocusEvent<HTMLDivElement>) => {
      const element = container.current;
      if (element === null || !(event.target instanceof HTMLElement)) return;
      const item = itemsOf(element).find((candidate) => candidate.contains(event.target));
      if (item === undefined) return;
      current.current = item;
      applyTabOrder();
    };

    const onKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
      const element = container.current;
      if (element === null || !(event.target instanceof Node) || !element.contains(event.target)) return;
      // A field that takes text keeps these keys for its caret; Tab still leaves it, so nothing traps focus.
      if (event.target instanceof Element && event.target.matches(TEXT_ENTRY)) return;
      // With a modifier the key is a shortcut of the browser or the system (Alt+Left goes back).
      if (event.altKey || event.ctrlKey || event.metaKey) return;
      const items = itemsOf(element);
      if (items.length === 0) return;
      const at = items.findIndex((item) => item.contains(event.target instanceof Node ? event.target : null));
      const target = {
        ArrowRight: items[(at + 1) % items.length],
        ArrowLeft: items[(at - 1 + items.length) % items.length],
        Home: items[0],
        End: items.at(-1),
      }[event.key];
      if (target === undefined) return;
      event.preventDefault();
      current.current = target;
      applyTabOrder();
      target.focus();
    };

    return (
      <div
        ref={setReference}
        role="toolbar"
        aria-label={label}
        aria-labelledby={labelledBy}
        aria-orientation="horizontal"
        data-testid={testId}
        className={cn("flex items-center", className)}
        onFocus={onFocus}
        onKeyDown={onKeyDown}
      >
        {children}
      </div>
    );
  }
);
Toolbar.displayName = "Toolbar";
