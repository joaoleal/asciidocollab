"use client";

import * as React from "react";
import { Minus, Plus } from "lucide-react";
import { cn } from "@/lib/utilities";
import { IconButton } from "./button";

/** One end of a stepper: the step down or the step up. */
export interface StepperStep {
  // The accessible name, and the tooltip unless `tooltip` says more.
  label: string;
  tooltip?: string;
  // Defaults to a minus for the step down and a plus for the step up.
  icon?: React.ReactElement;
  onStep: () => void;
  // Why it cannot step now, such as being at the end of the range. It stays focusable and says so.
  disabledReason?: string | null | false;
  "data-testid"?: string;
}

/** Settings of a value with a step down and a step up around it. */
export interface StepperProperties {
  decrease: StepperStep;
  increase: StepperStep;
  // The value between the steps: a `StepperValue`, or a `Select` with `frame="joined"` when the values have names.
  children: React.ReactNode;
  // The same heights as buttons, so a stepper lines up with the controls beside it.
  size?: "form" | "toolbar" | "compact";
}

/** The frame's height, which the steps and the value fill. */
const HEIGHTS = { form: "h-9", toolbar: "h-8", compact: "h-6" } as const;

/**
 * The app's one control for a value stepped down and up: `− value +` drawn as a single framed control.
 *
 * The frame is a border drawn over its children, so the steps and the value keep the full height and the dividers
 * between them are the value's own sides. Each part is focusable on its own; in a `Toolbar` the arrows move
 * between them like any other control.
 *
 * @param props - The two steps, the value and the size.
 * @returns The framed control.
 */
export function Stepper({ decrease, increase, children, size = "compact" }: StepperProperties) {
  const step = (part: StepperStep, fallback: React.ReactElement) => (
    <IconButton
      size={size}
      variant="segment"
      label={part.label}
      tooltip={part.tooltip}
      icon={part.icon ?? fallback}
      onClick={part.onStep}
      disabledReason={part.disabledReason}
      data-testid={part["data-testid"]}
    />
  );
  return (
    <div
      className={cn(
        "relative inline-flex shrink-0 items-stretch overflow-hidden rounded-md bg-background",
        // The frame is drawn last, over the parts, so they keep the full height; a positioned part (a select) cannot cover it.
        "after:pointer-events-none after:absolute after:inset-0 after:rounded-md after:border after:border-input after:content-['']",
        HEIGHTS[size]
      )}
    >
      {step(decrease, <Minus />)}
      {children}
      {step(increase, <Plus />)}
    </div>
  );
}

/** Settings of the number between a stepper's two steps. */
export interface StepperValueProperties {
  // The accessible name, such as "Font size".
  label: string;
  value: number;
  min: number;
  max: number;
  // What is shown and announced, such as "14 px".
  text: string;
  // How far Page Up and Page Down move, against 1 for the arrows.
  largeStep: number;
  /**
   * Sets a new value, always inside `min` and `max`.
   *
   * @param value - The value chosen.
   */
  onChange: (value: number) => void;
  size?: "form" | "toolbar" | "compact";
  "data-testid"?: string;
}

const VALUE_SIZES = { form: "min-w-16 px-3 text-sm", toolbar: "min-w-14 px-2.5 text-sm", compact: "min-w-11 px-2 text-xs" } as const;

/** The keys a toolbar moves its focus with; inside one, Home and End are left to it. */
const ROVING_KEYS = new Set(["Home", "End"]);

/**
 * A number stepped from the keyboard, as the W3C spinbutton pattern describes: ArrowUp and ArrowDown move it by 1,
 * Page Up and Page Down by `largeStep`, Home and End to the ends of the range (except inside a toolbar, whose own
 * Home and End win). It is not typed into, so ArrowLeft and ArrowRight stay free for a toolbar.
 *
 * @param props - The value, its range and its setter.
 * @returns The focusable value.
 */
export function StepperValue({ label, value, min, max, text, largeStep, onChange, size = "compact", "data-testid": testId }: StepperValueProperties) {
  const onKeyDown = (event: React.KeyboardEvent<HTMLSpanElement>) => {
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    if (ROVING_KEYS.has(event.key) && event.currentTarget.closest("[role='toolbar']") !== null) return;
    const moves: Record<string, number> = {
      ArrowUp: value + 1,
      ArrowDown: value - 1,
      PageUp: value + largeStep,
      PageDown: value - largeStep,
      Home: min,
      End: max,
    };
    if (!(event.key in moves)) return;
    event.preventDefault();
    const next = Math.min(Math.max(moves[event.key], min), max);
    if (next !== value) onChange(next);
  };
  return (
    <span
      role="spinbutton"
      tabIndex={0}
      aria-label={label}
      aria-valuenow={value}
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuetext={text}
      data-testid={testId}
      onKeyDown={onKeyDown}
      className={cn(
        "inline-flex cursor-default select-none items-center justify-center border-x border-input text-foreground tabular-nums",
        "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
        VALUE_SIZES[size]
      )}
    >
      {text}
    </span>
  );
}
