"use client";

import * as React from "react";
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
  return (
    <div
      role={GROUP_ROLE[kind]}
      aria-label={label}
      data-testid={testId}
      className={cn(
        "shrink-0 items-stretch overflow-hidden rounded-md border border-input",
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
                active ? cn("bg-accent text-accent-foreground", PRESSED_INDICATOR) : "text-muted-foreground hover:bg-accent/60 hover:text-foreground",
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
    </div>
  );
}
