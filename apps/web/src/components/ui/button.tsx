"use client";

import * as React from "react";
import { Slot, Slottable } from "@radix-ui/react-slot";
import { cva } from "class-variance-authority";
import { ChevronDown, Ellipsis, Loader2, MoreHorizontal } from "lucide-react";
import { PRESSED_INDICATOR } from "./pressed-indicator";
import { Tooltip } from "./tooltip";
import { useDelayedFlag } from "@/hooks/use-delayed-flag";

/**
 * Every button of the app. The look is closed on purpose: a caller picks a `size` by WHERE the button
 * sits and a `variant` by how much it matters, and cannot reach height, padding, font or icon size.
 */
const buttonVariants = cva(
  [
    "inline-flex shrink-0 select-none items-center justify-center whitespace-nowrap rounded-md font-medium transition-colors",
    "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 ring-offset-background",
    "disabled:opacity-50 aria-disabled:cursor-not-allowed aria-disabled:opacity-50",
    "[&_svg]:pointer-events-none [&_svg]:shrink-0",
  ],
  {
    variants: {
      variant: {
        default: "bg-primary text-primary-foreground",
        destructive: "bg-destructive text-destructive-foreground",
        outline: "border border-input bg-background",
        secondary: "bg-secondary text-secondary-foreground",
        ghost: "",
        // Only for the ends of a `Stepper`, whose frame draws the border and the corners.
        segment: "rounded-none focus-visible:ring-inset focus-visible:ring-offset-0",
      },
      size: {
        form: "h-9 gap-2 text-sm [&_svg]:h-4 [&_svg]:w-4",
        toolbar: "h-8 gap-1.5 text-sm [&_svg]:h-4 [&_svg]:w-4",
        compact: "h-6 gap-1 text-xs [&_svg]:h-3.5 [&_svg]:w-3.5",
      },
      shape: { text: "", icon: "p-0", "icon-menu": "gap-0 px-1" },
      layout: { hug: "", fill: "w-full", end: "ml-auto" },
      enabled: { true: "", false: "" },
      pressed: { true: "bg-accent text-accent-foreground", false: "" },
      // The bar follows `aria-pressed` only: an open menu trigger shares the fill, not the toggle state.
      toggledOn: { true: PRESSED_INDICATOR, false: "" },
    },
    compoundVariants: [
      { size: "form", shape: "text", class: "px-4" },
      { size: "toolbar", shape: "text", class: "px-2.5" },
      { size: "compact", shape: "text", class: "px-2" },
      { size: "form", shape: "icon", class: "w-9" },
      { size: "toolbar", shape: "icon", class: "w-8" },
      { size: "compact", shape: "icon", class: "w-6" },
      { size: "compact", variant: "ghost", pressed: false, class: "text-muted-foreground" },
      { enabled: true, variant: "default", class: "hover:bg-primary/90" },
      { enabled: true, variant: "destructive", class: "hover:bg-destructive/90" },
      { enabled: true, variant: "outline", class: "hover:bg-accent hover:text-accent-foreground" },
      { enabled: true, variant: "secondary", class: "hover:bg-secondary/80" },
      { enabled: true, variant: "ghost", class: "hover:bg-accent hover:text-accent-foreground" },
      { enabled: true, variant: "segment", class: "hover:bg-accent hover:text-accent-foreground" },
    ],
  }
);

/**
 * Where a button sits, which is what decides its height: `form` (36px) in dialogs, forms and pages,
 * `toolbar` (32px) in a header, toolbar or banner, `compact` (24px) inside a side panel or a list row.
 */
export type ButtonSize = "form" | "toolbar" | "compact";

/** How much weight a button carries. One `default` or `destructive` button per dialog or toolbar. */
export type ButtonVariant = "default" | "destructive" | "outline" | "secondary" | "ghost" | "segment";

/** What pressing a button opens, when it does not simply act. */
export type ButtonOpens = "menu" | "panel" | "dialog";

type NativeButtonAttributes = Omit<
  React.ButtonHTMLAttributes<HTMLButtonElement>,
  "children" | "className" | "style" | "title" | "disabled" | "aria-haspopup" | "aria-disabled" | "aria-pressed"
>;

interface SharedButtonProperties extends NativeButtonAttributes {
  size?: ButtonSize;
  variant?: ButtonVariant;
  // Shows what pressing does before it is pressed: a menu or a panel below the button gets a chevron, a dialog gets three light dots.
  opens?: ButtonOpens;
  // Disables the button and says why, in its tooltip. A button cannot be disabled without a reason.
  disabledReason?: string | null | false;
  // The button's own action is running: shows a spinner and ignores presses.
  busy?: boolean;
  // Makes the button a toggle and gives its state.
  pressed?: boolean;
  // Where the button goes in its row: as wide as its text, the full width, or pushed to the end.
  layout?: "hug" | "fill" | "end";
  // Renders the single child element (a link) as the button.
  asChild?: boolean;
  // Closed on purpose; see `size`, `variant` and `layout`.
  className?: never;
  style?: never;
  // The tooltip replaces it: two tooltips on one button is a bug.
  title?: never;
}

/** A button with visible text. */
export interface ButtonProperties extends SharedButtonProperties {
  // The visible text. Never write "…" yourself: `opens="dialog"` adds the mark.
  children: React.ReactNode;
  // Shown before the text. The button sets its size.
  icon?: React.ReactElement;
  // Says more than the text does. Defaults to the button's name.
  tooltip?: string;
  // Below the widest breakpoint only the icon shows; the name and tooltip stay. Needs an `icon`.
  collapsible?: boolean;
}

/** A button that is only an icon, so its name and tooltip must be given. */
export interface IconButtonProperties extends Omit<SharedButtonProperties, "aria-label"> {
  // The accessible name, and the tooltip unless `tooltip` says more.
  label: string;
  tooltip?: string;
  // Optional only for a menu button, which falls back to the "more" dots.
  icon?: React.ReactElement;
  // Only with `asChild`: the link to render, without content of its own.
  children?: React.ReactElement;
}

/** The text a node shows, for a tooltip that repeats a label some screen widths hide. */
function textOf(node: React.ReactNode): string {
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map((child) => textOf(child)).join("");
  if (React.isValidElement<{ children?: React.ReactNode }>(node)) return textOf(node.props.children);
  return "";
}

interface FrameProperties extends SharedButtonProperties {
  shape: "text" | "icon" | "icon-menu";
  tooltipText: string;
  // True when the tooltip only repeats the name, so it is not announced twice.
  repeatsName: boolean;
  child?: React.ReactNode;
  renderContent: (slotted: React.ReactNode) => React.ReactNode;
}

/** The element, colours and behaviour the text and the icon button share. */
const ButtonFrame = React.forwardRef<HTMLButtonElement, FrameProperties>(
  (
    {
      shape,
      tooltipText,
      repeatsName,
      child,
      renderContent,
      size = "form",
      variant = "default",
      opens,
      disabledReason,
      busy = false,
      pressed,
      layout = "hug",
      asChild = false,
      type = "button",
      onClick,
      onPointerDown,
      onKeyDown,
      className: _className,
      style: _style,
      title: _title,
      ...rest
    },
    reference
  ) => {
    const reason = disabledReason || null;
    const inactive = reason !== null || busy;
    // `aria-disabled` rather than `disabled`: the button stays focusable and hoverable, which is what
    // lets its tooltip tell every user why it cannot be pressed. Presses are swallowed here instead.
    const behaviour = inactive
      ? {
          "aria-disabled": true,
          onClick: (event: React.MouseEvent<HTMLButtonElement>) => {
            event.preventDefault();
            event.stopPropagation();
          },
        }
      : { onClick, onPointerDown, onKeyDown };
    const shared = {
      ...rest,
      ...behaviour,
      ...(opens !== undefined && { "aria-haspopup": opens === "panel" ? "dialog" as const : opens }),
      ...(pressed !== undefined && { "aria-pressed": pressed }),
      ...(busy && { "aria-busy": true }),
      ...(reason === null && repeatsName && { "aria-describedby": rest["aria-describedby"] }),
      "data-button-size": size,
      className: buttonVariants({ variant, size, shape, layout, enabled: !inactive, pressed: pressed === true || rest["aria-expanded"] === true, toggledOn: pressed === true }),
    };
    const element = asChild ? (
      <Slot {...shared} ref={reference}>
        <Slottable child={child}>{(slotted) => renderContent(slotted)}</Slottable>
      </Slot>
    ) : (
      <button {...shared} type={type} ref={reference}>
        {renderContent(child)}
      </button>
    );
    return <Tooltip content={reason ?? tooltipText}>{element}</Tooltip>;
  }
);
ButtonFrame.displayName = "ButtonFrame";

const SPINNER = <Loader2 className="animate-spin" />;

/** The dialog mark inside a tooltip's text, set apart from the name like the drawn one. */
const DIALOG_MARK_TEXT = " \u22EF";

/**
 * Marks a button or menu entry that opens a dialog: three light dots, set apart from the name so they never read as
 * a name cut short. Hidden from assistive tech, which hears `aria-haspopup` instead.
 */
export function OpensDialogMark() {
  return <Ellipsis aria-hidden="true" data-opens-dialog="" className="h-3.5 w-3.5 shrink-0 opacity-60" />;
}

/** A button with text, and optionally an icon before it. */
const Button = React.forwardRef<HTMLButtonElement, ButtonProperties>(
  ({ children, icon, tooltip, collapsible = false, ...properties }, reference) => {
    const { opens, busy } = properties;
    const name = properties["aria-label"] ?? textOf(children).trim();
    // The spinner waits out short work and then stays a moment, so a quick action never blinks it.
    const spinning = useDelayedFlag(busy === true);
    const shownIcon = spinning ? SPINNER : icon;
    const collapses = collapsible && icon !== undefined;
    return (
      <ButtonFrame
        {...properties}
        ref={reference}
        aria-label={properties["aria-label"] ?? (collapses ? name : undefined)}
        shape="text"
        tooltipText={tooltip ?? (name === "" ? "" : `${name}${opens === "dialog" ? DIALOG_MARK_TEXT : ""}`)}
        repeatsName={tooltip === undefined || tooltip === name}
        child={children}
        renderContent={(slotted) => (
          <>
            {shownIcon && (
              <span aria-hidden="true" className="inline-flex shrink-0">
                {shownIcon}
              </span>
            )}
            {/* The mark belongs to the visible text, so a button that shows none has no lone dots. */}
            {slotted !== null && slotted !== undefined && slotted !== "" && (
              <>
                <span className={collapses ? "hidden min-w-0 truncate 2xl:inline" : "min-w-0 truncate"}>{slotted}</span>
                {opens === "dialog" && (
                  <span className={collapses ? "hidden shrink-0 2xl:inline-flex" : "inline-flex shrink-0"}>
                    <OpensDialogMark />
                  </span>
                )}
              </>
            )}
            {(opens === "menu" || opens === "panel") && <ChevronDown aria-hidden="true" data-opens-menu="" />}
          </>
        )}
      />
    );
  }
);
Button.displayName = "Button";

/** A square button showing only an icon; its label is its name and its tooltip. */
const IconButton = React.forwardRef<HTMLButtonElement, IconButtonProperties>(
  ({ label, icon, tooltip, children, ...properties }, reference) => {
    const { opens, busy } = properties;
    const spinning = useDelayedFlag(busy === true);
    const shownIcon = spinning ? SPINNER : (icon ?? <MoreHorizontal />);
    const needsChevron = (opens === "menu" || opens === "panel") && icon !== undefined;
    return (
      <ButtonFrame
        variant="ghost"
        {...properties}
        ref={reference}
        aria-label={label}
        shape={needsChevron ? "icon-menu" : "icon"}
        tooltipText={`${tooltip ?? label}${opens === "dialog" ? DIALOG_MARK_TEXT : ""}`}
        repeatsName={tooltip === undefined || tooltip === label}
        child={children}
        renderContent={() => (
          <>
            <span aria-hidden="true" className="inline-flex shrink-0">
              {shownIcon}
            </span>
            {needsChevron && <ChevronDown aria-hidden="true" data-opens-menu="" />}
          </>
        )}
      />
    );
  }
);
IconButton.displayName = "IconButton";

export { Button, IconButton };
