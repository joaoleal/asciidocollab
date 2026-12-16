'use client';

import { useId, useRef, useState } from 'react';
import { Input } from '@/components/ui/input';
import { cn } from '@/lib/utilities';

/** Props for {@link BranchCombobox}. */
export interface BranchComboboxProperties {
  /** The input's id, so a `<label htmlFor>` names it. */
  id: string;
  /** The chosen branch (or, with `allowCustom`, whatever has been typed). */
  value: string;
  /**
   * Called with the newly chosen branch.
   *
   * @param value - The branch now chosen.
   */
  onChange: (value: string) => void;
  /** The branches to offer, already sorted. */
  options: readonly string[];
  /** The remote's default branch, marked as such in the list. */
  defaultOption?: string | null;
  /**
   * When true the field is free text and the options are only suggestions (a branch that does not
   * exist yet may be named); when false only an offered branch can be chosen.
   */
  allowCustom: boolean;
  /** Disables the field while a request is in flight. */
  disabled?: boolean;
  /** Shown while the field is empty. */
  placeholder?: string;
  /** Id of the element describing the field (its lookup status line). */
  describedBy?: string;
}

/**
 * A searchable branch picker following the WAI-ARIA combobox pattern: typing filters the offered
 * branches, the arrow keys move through them, Enter or a click chooses one, and Escape closes the
 * list. As a strict select (`allowCustom` false) leaving the field restores the last chosen branch,
 * so a non-existent branch is never kept; as free text with suggestions (`allowCustom` true) what is
 * typed is the value.
 *
 * @param properties - The field's id, value, options, and mode.
 * @returns The input plus its popup list of branches.
 */
export function BranchCombobox({
  id,
  value,
  onChange,
  options,
  defaultOption = null,
  allowCustom,
  disabled = false,
  placeholder,
  describedBy,
}: BranchComboboxProperties) {
  const listId = useId();
  const [open, setOpen] = useState(false);
  // What is being typed to filter the list; null while showing the chosen value unfiltered.
  const [query, setQuery] = useState<string | null>(null);
  const [activeIndex, setActiveIndex] = useState(-1);
  // True between a focus and the mouse-up of the click that caused it.
  const justFocused = useRef(false);

  const filter = (query ?? '').trim().toLowerCase();
  const visible = filter.length === 0 ? options : options.filter((option) => option.toLowerCase().includes(filter));
  const shown = open && !disabled && (visible.length > 0 || !allowCustom);

  const close = () => {
    setOpen(false);
    setQuery(null);
    setActiveIndex(-1);
  };

  const choose = (option: string) => {
    onChange(option);
    close();
  };

  const openList = () => {
    if (disabled) return;
    setOpen(true);
  };

  const move = (step: 1 | -1) => {
    if (!open) openList();
    if (visible.length === 0) return;
    setActiveIndex((current) => {
      if (current < 0) return step === 1 ? 0 : visible.length - 1;
      return (current + step + visible.length) % visible.length;
    });
  };

  const handleKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (disabled) return;
    switch (event.key) {
      case 'ArrowDown': {
        event.preventDefault();
        move(1);
        break;
      }
      case 'ArrowUp': {
        event.preventDefault();
        move(-1);
        break;
      }
      case 'Enter': {
        const active = shown && activeIndex >= 0 ? visible[activeIndex] : undefined;
        if (active !== undefined) {
          event.preventDefault();
          choose(active);
        } else if (!allowCustom) {
          // A strict select never submits the form from the search box.
          event.preventDefault();
        }
        break;
      }
      case 'Escape': {
        if (open) {
          event.preventDefault();
          event.stopPropagation();
          close();
        }
        break;
      }
      default: {
        break;
      }
    }
  };

  const activeOption = shown && activeIndex >= 0 ? visible[activeIndex] : undefined;
  const optionId = (index: number) => `${listId}-option-${index}`;

  return (
    <div className="relative">
      <Input
        id={id}
        role="combobox"
        aria-expanded={shown}
        aria-controls={listId}
        aria-autocomplete="list"
        aria-describedby={describedBy}
        aria-activedescendant={activeOption === undefined ? undefined : optionId(activeIndex)}
        autoComplete="off"
        value={query ?? value}
        placeholder={placeholder}
        disabled={disabled}
        onFocus={(event) => {
          // Selected, so the first keystroke starts a search rather than appending to the branch.
          event.currentTarget.select();
          justFocused.current = true;
          openList();
        }}
        onMouseUp={(event) => {
          // The mouse-up of the click that focused the field would otherwise put the caret where it
          // landed and drop the selection made on focus.
          if (justFocused.current) event.preventDefault();
          justFocused.current = false;
        }}
        onChange={(event) => {
          setQuery(event.target.value);
          setActiveIndex(-1);
          openList();
          if (allowCustom) onChange(event.target.value);
        }}
        onBlur={() => {
          justFocused.current = false;
          close();
        }}
        onKeyDown={(event) => {
          justFocused.current = false;
          handleKeyDown(event);
        }}
      />
      {shown && (
        <ul
          id={listId}
          role="listbox"
          className="absolute z-10 mt-1 max-h-48 w-full overflow-auto rounded-md border border-input bg-background py-1 text-sm shadow-md"
        >
          {visible.length === 0 ? (
            <li className="px-3 py-1.5 text-muted-foreground">No branch matches</li>
          ) : (
            visible.map((option, index) => (
              <li
                key={option}
                id={optionId(index)}
                role="option"
                aria-selected={option === value}
                data-value={option}
                // Chosen on pointer-down so the input's blur (which closes the list) cannot win.
                onMouseDown={(event) => {
                  event.preventDefault();
                  choose(option);
                }}
                onClick={() => choose(option)}
                className={cn(
                  'flex cursor-pointer items-center justify-between px-3 py-1.5',
                  index === activeIndex && 'bg-secondary',
                  option === value && 'font-medium',
                )}
              >
                <span>{option}</span>
                {option === defaultOption && <span className="text-xs text-muted-foreground">default</span>}
              </li>
            ))
          )}
        </ul>
      )}
    </div>
  );
}
