"use client";

import * as React from "react";
import * as SelectPrimitive from "@radix-ui/react-select";
import { Check, ChevronDown } from "lucide-react";
import { cn } from "@/lib/utilities";
import { OVERLAY_ENTER_MOTION } from "./motion";
import { SCROLL_AREA_CLASS } from "./scroll-area";
import { Tooltip } from "./tooltip";

/** One choice of a select. */
export interface SelectOption<Value extends string = string> {
  // An empty string is allowed, for a "Not set" choice.
  value: Value;
  label: string;
  // Drawn before the label, in the list and in the closed box.
  icon?: React.ReactElement;
  // Says what the choice means, on lines of its own under the label in the list.
  description?: string;
  // Why the option cannot be picked. It stays in the list, disabled, with this reason after its label.
  unavailable?: string | null;
}

/** Settings of a drop-down choice. Name it: an `id` that a `Label` points at, or an `aria-label`. */
export interface SelectProperties<Value extends string> {
  id?: string;
  "aria-label"?: string;
  "aria-describedby"?: string;
  value: Value;
  onChange: (value: Value) => void;
  options: readonly SelectOption<Value>[];
  disabled?: boolean;
  // Why it cannot be changed. Like a button's: it stays focusable and its tooltip says this.
  disabledReason?: string | false | null;
  // Says more than the name does.
  tooltip?: string;
  // Shown, muted, in the closed box while the value matches no option: a choice still to be made.
  placeholder?: string;
  // The same heights as a button's, so both match in one row.
  size?: "form" | "toolbar" | "compact";
  // As wide as its container, or as its longest label.
  layout?: "fill" | "hug";
  // `joined` inside a `Stepper`, whose frame draws the outer border: the box keeps only its dividers.
  frame?: "own" | "joined";
  "data-testid"?: string;
}

const SIZES = {
  form: "h-9 px-3 text-sm",
  toolbar: "h-8 px-2.5 text-sm",
  compact: "h-6 px-2 text-xs",
} as const;

/** Stands for the empty value inside Radix, which keeps the empty string for itself. */
const UNSET = "\u0000unset";
const toKey = (value: string) => (value === "" ? UNSET : value);

/** How long a pause ends the word being typed to find an option, in ms. */
const TYPING_PAUSE_MS = 1000;

/** The keys a toolbar moves its focus with, which a select inside one leaves to it. */
const ROVING_KEYS = new Set(["ArrowLeft", "ArrowRight", "Home", "End"]);

/** Finds the option that a key moves to while the list is closed. A key that does not move gives undefined. */
function movedTo<Option extends SelectOption>(key: string, options: readonly Option[], value: string): Option | undefined {
  const pickable = options.filter((option) => !option.unavailable);
  const index = pickable.findIndex((option) => option.value === value);
  const moves: Record<string, number> = {
    ArrowDown: index + 1,
    ArrowRight: index + 1,
    ArrowUp: index - 1,
    ArrowLeft: index - 1,
    Home: 0,
    End: pickable.length - 1,
  };
  if (!(key in moves)) return undefined;
  return pickable[Math.min(Math.max(moves[key], 0), pickable.length - 1)];
}

/** Finds the next option starting with what was typed. One letter typed again and again goes round its matches. */
function typedOption<Option extends SelectOption>(typed: string, options: readonly Option[], value: string): Option | undefined {
  const pickable = options.filter((option) => !option.unavailable);
  const repeated = [...typed].every((letter) => letter === typed[0]);
  const search = (repeated ? typed[0] : typed).toLowerCase();
  const index = pickable.findIndex((option) => option.value === value);
  // A longer word may still match the option it is on; a single letter moves on to the next.
  const from = search.length === 1 ? index + 1 : Math.max(index, 0);
  return [...pickable.slice(from), ...pickable.slice(0, from)].find((option) => option.label.toLowerCase().startsWith(search));
}

/**
 * The keys of a closed native select, which Radix answers by opening the list: arrows, Home and End
 * change the value in place, and typing finds an option. On macOS an arrow opens the list natively, so
 * there the arrows are left to Radix. Enter, Space and Alt with an arrow open the list everywhere.
 */
function useClosedKeys<Option extends SelectOption>(options: readonly Option[], value: string, pick: (option: Option) => void) {
  const typed = React.useRef({ text: "", at: 0 });
  return (event: React.KeyboardEvent) => {
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    // In a toolbar, left, right, Home and End move between its controls; only up and down change the value.
    if (ROVING_KEYS.has(event.key) && event.currentTarget instanceof Element && event.currentTarget.closest("[role='toolbar']") !== null) return;
    let target: Option | undefined;
    if (event.key.length === 1) {
      const pending = event.timeStamp - typed.current.at < TYPING_PAUSE_MS ? typed.current.text : "";
      if (event.key === " " && pending === "") return;
      typed.current = { text: pending + event.key, at: event.timeStamp };
      target = typedOption(typed.current.text, options, value);
    } else {
      if (event.key.startsWith("Arrow") && navigator.platform.startsWith("Mac")) return;
      target = movedTo(event.key, options, value);
      if (target === undefined) return;
    }
    // Also keeps Radix from acting on the same key.
    event.preventDefault();
    if (target !== undefined && target.value !== value) pick(target);
  };
}

/**
 * The app's one drop-down choice, in place of the native element: options can have icons and say why
 * they are unavailable, and it looks the same in every browser. The keyboard works as on a native one,
 * and typing finds an option, so it also suits long lists.
 */
export function Select<Value extends string>({
  id,
  value,
  onChange,
  options,
  disabled = false,
  disabledReason,
  tooltip,
  placeholder,
  size = "form",
  layout = "fill",
  frame = "own",
  "aria-label": label,
  "aria-describedby": describedBy,
  "data-testid": testId,
}: SelectProperties<Value>) {
  const [open, setOpen] = React.useState(false);
  const chosen = options.find((option) => option.value === value);
  const reason = disabledReason || null;
  const closedKeys = useClosedKeys(options, value, (option) => onChange(option.value));
  const swallow = (event: React.SyntheticEvent) => event.preventDefault();
  // A browser still sends this event to a button that a disabled fieldset turned off, and Radix opens on it.
  const swallowWhenDisabled = (event: React.PointerEvent) => {
    if (event.currentTarget.matches(":disabled")) event.preventDefault();
  };
  const behaviour =
    reason === null
      ? { onKeyDown: open ? undefined : closedKeys, onPointerDown: swallowWhenDisabled }
      : {
          "aria-disabled": true,
          onPointerDown: swallow,
          onClick: swallow,
          // Tab still has to leave the control.
          onKeyDown: (event: React.KeyboardEvent) => event.key !== "Tab" && event.preventDefault(),
        };
  return (
    // The box to position the hidden native select in that Radix adds inside a form. Without it that
    // element sits at the end of the page and makes the page longer.
    <span className={cn("relative", layout === "fill" ? "block w-full min-w-0" : "inline-block max-w-full shrink-0")}>
      <SelectPrimitive.Root
        value={toKey(value)}
        disabled={disabled}
        open={open && !disabled && reason === null}
        onOpenChange={setOpen}
        onValueChange={(next) => {
          const picked = options.find((option) => toKey(option.value) === next);
          if (picked !== undefined) onChange(picked.value);
        }}
      >
        <Tooltip content={reason ?? tooltip}>
          <SelectPrimitive.Trigger
            id={id}
            aria-label={label}
            aria-describedby={describedBy}
            data-testid={testId}
            {...behaviour}
            className={cn(
              "flex items-center gap-2 border-input bg-background text-left text-foreground transition-colors hover:bg-accent/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50 aria-disabled:cursor-not-allowed aria-disabled:opacity-50",
              frame === "own" ? "rounded-md border" : "rounded-none border-x focus-visible:ring-inset",
              SIZES[size],
              layout === "fill" ? "w-full" : "w-fit min-w-24 max-w-full"
            )}
          >
            <span className="pointer-events-none grid min-w-0 flex-1">
              {chosen === undefined && placeholder !== undefined ? (
                <span className="truncate text-muted-foreground">{placeholder}</span>
              ) : (
                <OptionText icon={chosen?.icon} label={chosen?.label ?? ""} />
              )}
              {layout === "hug" &&
                options.map((option) => (
                  // Keeps the box as wide as its longest label. Generated content, so it is no text of the page.
                  <span
                    key={option.value}
                    aria-hidden="true"
                    data-label={option.label}
                    className={cn("invisible col-start-1 row-start-1 h-0 whitespace-nowrap before:content-[attr(data-label)]", option.icon && "pl-6")}
                  />
                ))}
            </span>
            <SelectPrimitive.Icon className="ml-auto shrink-0">
              <ChevronDown className={cn("opacity-60", size === "compact" ? "h-3.5 w-3.5" : "h-4 w-4")} aria-hidden="true" />
            </SelectPrimitive.Icon>
          </SelectPrimitive.Trigger>
        </Tooltip>
        <SelectPrimitive.Portal>
          <SelectPrimitive.Content
            position="popper"
            sideOffset={4}
            collisionPadding={8}
            className={cn(
              "z-[60] max-h-[min(24rem,var(--radix-select-content-available-height))] min-w-[var(--radix-select-trigger-width)] max-w-[min(40rem,calc(100vw-1rem))] overflow-hidden rounded-md border bg-popover text-popover-foreground shadow-md",
              OVERLAY_ENTER_MOTION,
              "origin-[var(--radix-select-content-transform-origin)]"
            )}
          >
            <SelectPrimitive.Viewport className={cn("p-1", SCROLL_AREA_CLASS)}>
              {/* Only while open: Radix would otherwise keep every option of every select mounted. */}
              {open && options.map((option) => <Item key={option.value} option={option} />)}
            </SelectPrimitive.Viewport>
          </SelectPrimitive.Content>
        </SelectPrimitive.Portal>
      </SelectPrimitive.Root>
    </span>
  );
}

/** One row of the open list, with a tick on the current choice. */
function Item({ option }: { option: SelectOption }) {
  const descriptionId = React.useId();
  return (
    <SelectPrimitive.Item
      value={toKey(option.value)}
      aria-describedby={option.description === undefined ? undefined : descriptionId}
      disabled={Boolean(option.unavailable)}
      className="relative flex cursor-default select-none items-center gap-2 rounded-sm py-1.5 pl-2 pr-8 text-sm outline-none focus:bg-accent focus:text-accent-foreground data-[disabled]:text-muted-foreground"
    >
      <span className="min-w-0">
        <SelectPrimitive.ItemText>
          <OptionText icon={option.icon} label={option.unavailable ? `${option.label} (${option.unavailable})` : option.label} />
        </SelectPrimitive.ItemText>
        {option.description !== undefined && (
          <span id={descriptionId} className="mt-0.5 block max-w-72 text-xs text-muted-foreground">
            {option.description}
          </span>
        )}
      </span>
      <SelectPrimitive.ItemIndicator className="absolute right-2">
        <Check className="h-4 w-4" aria-hidden="true" />
      </SelectPrimitive.ItemIndicator>
    </SelectPrimitive.Item>
  );
}

/** An option's icon and label on one line. */
function OptionText({ icon, label }: { icon?: React.ReactElement; label: string }) {
  return (
    <span className="col-start-1 row-start-1 flex min-w-0 items-center gap-2 tabular-nums">
      {icon && (
        <span aria-hidden="true" className="inline-flex shrink-0 [&_svg]:h-4 [&_svg]:w-4">
          {icon}
        </span>
      )}
      <span className="truncate">{label}</span>
    </span>
  );
}
