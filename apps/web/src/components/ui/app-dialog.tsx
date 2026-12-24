"use client";

import * as React from "react";
import * as Dialog from "@radix-ui/react-dialog";
import type { LucideIcon } from "lucide-react";
import { AlertTriangle } from "lucide-react";
import { cn } from "@/lib/utilities";
import { FADE_MOTION, OVERLAY_MOTION } from "./motion";
import { SCROLL_AREA_CLASS } from "./scroll-area";

/** The widths a dialog can have. `full` is for side-by-side editors and also takes the full height. */
const WIDTHS = {
  sm: "max-w-md",
  md: "max-w-xl",
  lg: "max-w-3xl",
  xl: "max-w-5xl",
  full: "h-[calc(100dvh-2rem)] max-w-[1800px]",
} as const;

/** The name of one of the fixed dialog widths. */
export type AppDialogSize = keyof typeof WIDTHS;

/**
 * How a dialog speaks. A warning or destructive one has to name what the user can lose, so a warning
 * sign above "nothing is lost" cannot be written.
 */
export type AppDialogTone =
  | { tone?: "neutral"; risk?: never }
  | {
      tone: "warning" | "destructive";
      // One sentence naming what can be lost, for example "3 uncommitted files will be deleted."
      risk: string;
    };

interface AppDialogBaseProperties {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  // Says what the dialog is about. Shown before the title in the tone's colour.
  icon: LucideIcon;
  title: string;
  // One or two sentences under the title; also the dialog's accessible description.
  description: React.ReactNode;
  // What the dialog is about to do or ask. Scrolls when it does not fit.
  children?: React.ReactNode;
  // The buttons, the main one last. They stay visible however long the body is.
  footer: React.ReactNode;
  // The dialog's one error, shown directly above the buttons and announced when it appears.
  error?: string | null;
  size?: AppDialogSize;
  // `fill` is for a body with scrolling lists or panes in it: they share the height and scroll on their
  // own, and the body itself stays still.
  body?: "scroll" | "fill";
  // Turns body and footer into one form, so a footer button of type "submit" submits it.
  onSubmit?: (event: React.SyntheticEvent<HTMLFormElement>) => void;
  // What closes the dialog besides its buttons. Nothing by default, so typed text survives a stray click.
  dismissal?: "buttons" | "escape" | "escape-or-outside";
  onOpenAutoFocus?: (event: Event) => void;
  onCloseAutoFocus?: (event: Event) => void;
  "data-testid"?: string;
}

/** Everything a dialog needs, checked by type: icon, title, description, buttons and an honest tone. */
export type AppDialogProperties = AppDialogBaseProperties & AppDialogTone;

// The red is the diffs' removed-text one: `destructive` is a surface colour, too dark for text on the dark theme.
const ICON_COLOURS = {
  neutral: "text-primary",
  warning: "text-[hsl(var(--warning))]",
  destructive: "text-[hsl(var(--diff-removed))]",
} as const;

const RISK_COLOURS = {
  warning: "border-[hsl(var(--warning-border))] bg-[hsl(var(--warning-bg))] text-[hsl(var(--warning))]",
  destructive: "border-[hsl(var(--diff-removed)/0.4)] bg-[hsl(var(--diff-removed)/0.1)] text-[hsl(var(--diff-removed))]",
} as const;

/**
 * The element to give the focus back to. An entry of a menu is gone once its menu closes, so the button
 * that opened the menu stands in for it.
 */
function lastingFocus(focused: Element | null): Element | null {
  let element = focused;
  for (let menu = element?.closest("[role=menu]"); menu; menu = element?.closest("[role=menu]")) {
    element = document.querySelector(`[id="${menu.getAttribute("aria-labelledby") ?? ""}"]`);
  }
  return element;
}

/**
 * The shell of every dialog: icon and title, description, a body that scrolls inside the window, the
 * dialog's one error, and buttons that never leave the screen.
 *
 * While it fades out it keeps showing what it showed when it was last open. Callers often derive the
 * content from the state that opens it, so by then the names in it are already gone.
 */
export function AppDialog(properties: AppDialogProperties) {
  const { open, onOpenChange, onOpenAutoFocus, onCloseAutoFocus } = properties;
  const lastOpen = React.useRef(properties);
  if (open) lastOpen.current = properties;
  const {
    icon: Icon,
    title,
    description,
    children,
    footer,
    error,
    size = "sm",
    body = "scroll",
    onSubmit,
    dismissal = "buttons",
    tone = "neutral",
    risk,
    "data-testid": testId,
  } = lastOpen.current;
  // Without a trigger element Radix leaves the focus on the page body when a dialog closes, so the
  // element that had it is remembered here and gets it back.
  const returnFocusTo = React.useRef<Element | null>(null);
  // A question with nothing under it has no body, so no gap is left where one would be.
  const hasBody = React.Children.toArray(children).length > 0;
  const content = (
    <>
      {hasBody && (
        <div
          data-dialog-body=""
          className={cn(
            "flex min-h-0 flex-1 flex-col gap-4 px-6 py-1",
            SCROLL_AREA_CLASS,
            // `fill` in a window too low for the panes' minimum heights still has to reach everything.
            body === "scroll" ? "overflow-y-auto" : "overflow-hidden [@media(max-height:680px)]:overflow-y-auto"
          )}
        >
          {children}
        </div>
      )}
      {error && (
        <div role="alert" className="mx-6 mt-3 shrink-0 break-words rounded-md bg-[hsl(var(--diff-removed)/0.1)] p-2 text-sm text-[hsl(var(--diff-removed))]">
          {error}
        </div>
      )}
      <div data-dialog-footer="" className="flex shrink-0 flex-wrap items-center justify-end gap-2 px-6 pb-6 pt-4">
        {footer}
      </div>
    </>
  );
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className={cn("fixed inset-0 z-50 bg-black/50", FADE_MOTION)} />
        <Dialog.Content
          data-testid={testId}
          data-tone={tone}
          className={cn(
            "fixed left-1/2 top-1/2 z-50 flex max-h-[calc(100dvh-2rem)] w-[calc(100vw-2rem)] -translate-x-1/2 -translate-y-1/2 flex-col rounded-lg border bg-background shadow-lg focus:outline-none",
            OVERLAY_MOTION,
            WIDTHS[size]
          )}
          onOpenAutoFocus={(event) => {
            returnFocusTo.current = lastingFocus(document.activeElement);
            onOpenAutoFocus?.(event);
          }}
          onCloseAutoFocus={(event) => {
            onCloseAutoFocus?.(event);
            const target = returnFocusTo.current;
            if (event.defaultPrevented || !(target instanceof HTMLElement) || !target.isConnected) return;
            event.preventDefault();
            target.focus();
          }}
          onEscapeKeyDown={(event) => {
            if (dismissal === "buttons") event.preventDefault();
          }}
          onPointerDownOutside={(event) => {
            if (dismissal !== "escape-or-outside") event.preventDefault();
          }}
        >
          <div className="shrink-0 px-6 pb-3 pt-6">
            <Dialog.Title className="flex items-start gap-2 text-lg font-semibold leading-6">
              <Icon data-dialog-icon="" className={cn("mt-0.5 h-5 w-5 shrink-0", ICON_COLOURS[tone])} aria-hidden="true" />
              <span className="min-w-0 break-words">{title}</span>
            </Dialog.Title>
            <Dialog.Description asChild>
              <div className="mt-1.5 space-y-2 text-sm text-muted-foreground">
                <div>{description}</div>
                {tone !== "neutral" && risk && (
                  <p className={cn("flex items-start gap-2 rounded-md border p-2 text-sm", RISK_COLOURS[tone])}>
                    <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                    <span className="min-w-0 break-words">{risk}</span>
                  </p>
                )}
              </div>
            </Dialog.Description>
          </div>
          {onSubmit ? (
            <form onSubmit={onSubmit} className="flex min-h-0 flex-1 flex-col">
              {content}
            </form>
          ) : (
            content
          )}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
