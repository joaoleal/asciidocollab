"use client";

import * as React from "react";
import { MOTION_EASE, MOTION_MOVE_MS, prefersReducedMotion } from "@/lib/motion/input-modality";
import { cn } from "@/lib/utilities";
import { PRESSED_INDICATOR } from "./pressed-indicator";
import { Tooltip } from "./tooltip";

/** One choice of a segmented control. */
export interface SegmentedOption<Value extends string> {
  value: Value;
  // The visible text, or the name and tooltip when only an icon is shown.
  label: string;
  icon?: React.ReactElement;
  iconOnly?: boolean;
  // Says more than the label does.
  tooltip?: string;
  testId?: string;
  // Tabs only: the option's element id, so its panel can be labelled by it.
  id?: string;
  // Tabs only: the id of the panel the option shows.
  controls?: string;
}

/** Settings of a row of mutually exclusive choices. */
export interface SegmentedControlProperties<Value extends string> {
  // The group's accessible name. Leave it out only inside a container that is already named.
  label?: string;
  options: readonly SegmentedOption<Value>[];
  value: Value;
  onChange: (value: Value) => void;
  // `tabs` switches what is shown below it, `radio` sets a value, `toggle` changes how something looks.
  kind?: "toggle" | "tabs" | "radio";
  // The same heights as buttons, so a control lines up with the buttons beside it.
  size?: "form" | "toolbar" | "compact";
  // `fill` shares the full width between the options, which continue on a second line when it is too narrow.
  layout?: "hug" | "fill";
  "data-testid"?: string;
}

const GROUP_ROLE = { toggle: "group", tabs: "tablist", radio: "radiogroup" } as const;
const SIZES = {
  form: "h-9 text-sm [&_svg]:h-4 [&_svg]:w-4",
  toolbar: "h-8 text-sm [&_svg]:h-4 [&_svg]:w-4",
  compact: "h-6 text-xs [&_svg]:h-3.5 [&_svg]:w-3.5",
} as const;

/** One option of a full-width control. Two pixels less than a button, for the border around them. */
const FILL_OPTION = { form: "h-[34px] grow", toolbar: "h-[30px] grow", compact: "h-[22px] grow" } as const;

/** The state attributes one option carries under the group's role. */
function stateOf(kind: "toggle" | "tabs" | "radio", active: boolean) {
  if (kind === "tabs") return { role: "tab", "aria-selected": active };
  if (kind === "radio") return { role: "radio", "aria-checked": active };
  return { "aria-pressed": active };
}

/**
 * Slides a copy of the chosen option's bar from the option chosen before to the new one, so the eye
 * follows the change. The options keep their own bar at rest, so the state never depends on this.
 * Runs only on a `hug` row (a wrapped `fill` row has no straight line to slide along), never under
 * Reduce Motion, and never where nothing has been laid out.
 *
 * @param value - The chosen option.
 * @param enabled - Whether the row may slide at all.
 * @returns Refs for the row, the sliding bar and each option, and whether a slide is under way.
 */
function useSlidingBar<Value extends string>(value: Value, enabled: boolean) {
  const group = React.useRef<HTMLDivElement>(null);
  const bar = React.useRef<HTMLSpanElement>(null);
  const options = React.useRef(new Map<Value, HTMLButtonElement>());
  const previous = React.useRef(value);
  const running = React.useRef<Animation | null>(null);
  const [sliding, setSliding] = React.useState(false);

  React.useLayoutEffect(() => {
    const from = previous.current;
    previous.current = value;
    if (from === value || !enabled || prefersReducedMotion()) return;
    const box = group.current?.getBoundingClientRect();
    const start = options.current.get(from)?.getBoundingClientRect();
    const end = options.current.get(value)?.getBoundingClientRect();
    const element = bar.current;
    if (!box || !start || !end || !element || typeof element.animate !== "function") return;
    if (start.width === 0 || end.width === 0) return;
    running.current?.cancel();
    // A 1 px bar scaled to each option's width, so only the compositor works while it moves.
    const animation = element.animate(
      [
        { transform: `translateX(${start.left - box.left}px) scaleX(${start.width})` },
        { transform: `translateX(${end.left - box.left}px) scaleX(${end.width})` },
      ],
      { duration: MOTION_MOVE_MS, easing: MOTION_EASE }
    );
    running.current = animation;
    setSliding(true);
    animation.onfinish = () => {
      if (running.current === animation) setSliding(false);
    };
  }, [value, enabled]);

  React.useEffect(() => () => running.current?.cancel(), []);

  const optionReference = (optionValue: Value) => (element: HTMLButtonElement | null) => {
    if (element) options.current.set(optionValue, element);
    else options.current.delete(optionValue);
  };
  return { group, bar, optionRef: optionReference, sliding };
}

/** A row of mutually exclusive choices, drawn as one framed control. */
export function SegmentedControl<Value extends string>({
  label,
  options,
  value,
  onChange,
  kind = "toggle",
  size = "compact",
  layout = "hug",
  "data-testid": testId,
}: SegmentedControlProperties<Value>) {
  const { group, bar, optionRef, sliding } = useSlidingBar(value, layout === "hug");
  return (
    <div
      ref={group}
      role={GROUP_ROLE[kind]}
      aria-label={label}
      data-testid={testId}
      className={cn(
        "relative shrink-0 items-stretch overflow-hidden rounded-md border border-input",
        SIZES[size],
        // The gaps show the border colour, so the dividers are also right between two lines.
        layout === "fill" ? "flex h-auto w-full flex-wrap gap-px bg-input" : "inline-flex bg-background"
      )}
    >
      {options.map((option, index) => {
        const active = option.value === value;
        const tooltip = option.tooltip ?? option.label;
        return (
          <Tooltip key={option.value} content={tooltip}>
            <button
              ref={optionRef(option.value)}
              type="button"
              {...stateOf(kind, active)}
              aria-label={option.iconOnly ? option.label : undefined}
              aria-description={option.tooltip}
              aria-describedby={undefined}
              id={option.id}
              aria-controls={option.controls}
              data-testid={option.testId}
              onClick={() => onChange(option.value)}
              className={cn(
                "inline-flex items-center justify-center gap-1.5 whitespace-nowrap px-2 font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                layout === "fill" ? FILL_OPTION[size] : index > 0 && "border-l border-input",
                option.iconOnly && "px-1.5",
                active ? cn("bg-accent text-accent-foreground", PRESSED_INDICATOR, sliding && "shadow-none") : "text-muted-foreground hover:bg-accent/60 hover:text-foreground",
                layout === "fill" && !active && "bg-background hover:bg-muted"
              )}
            >
              {option.icon && (
                <span aria-hidden="true" className="inline-flex shrink-0">
                  {option.icon}
                </span>
              )}
              {!option.iconOnly && option.label}
            </button>
          </Tooltip>
        );
      })}
      <span
        ref={bar}
        aria-hidden="true"
        data-testid="segmented-sliding-bar"
        className={cn("pointer-events-none absolute bottom-0 left-0 h-0.5 w-px origin-left bg-primary", !sliding && "invisible")}
      />
    </div>
  );
}
