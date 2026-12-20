import { IconButton } from '@/components/ui/button';
import { Select } from '@/components/ui/select';
import { ALargeSmall, Minus, Palette, Plus, WrapText, Map as MapIcon, UserRoundSearch } from 'lucide-react';
import type { EditorThemeValue } from '@/hooks/use-editor-preferences';
import { FONT_SIZE_MIN, FONT_SIZE_MAX } from '@/lib/editor-config';

interface EditorSettingsPanelProperties {
  fontSize: number;
  theme: EditorThemeValue;
  softWrap?: boolean;
  minimapEnabled?: boolean;
  blameEnabled?: boolean;
  setFontSize: (size: number) => void;
  setTheme: (theme: EditorThemeValue) => void;
  setSoftWrap?: (enabled: boolean) => void;
  setMinimapEnabled?: (enabled: boolean) => void;
  setBlameEnabled?: (enabled: boolean) => void;
}

/** The editor themes, in the order the theme lists show them. */
export const THEME_OPTIONS: { value: EditorThemeValue; label: string }[] = [
  { value: 'default',       label: 'Default' },
  { value: 'tomorrow',      label: 'Tomorrow' },
  { value: 'dracula',       label: 'Dracula' },
  { value: 'espresso',      label: 'Espresso' },
  { value: 'high-contrast', label: 'High Contrast' },
];

/** One step of the font size: the size it sets, and why it is unavailable at the end of the range. */
export interface FontSizeStep {
  /** The font size the step sets, kept inside the allowed range. */
  size: number;
  /** Why the step is unavailable, or null when it can be taken. */
  reason: string | null;
}

/**
 * The two steps from a font size, shared by the stepper and the More menu so both stop at the same ends.
 *
 * @param fontSize - The current editor font size in px.
 * @returns The step down and the step up.
 */
export function fontSizeSteps(fontSize: number): { smaller: FontSizeStep; larger: FontSizeStep } {
  return {
    smaller: { size: Math.max(FONT_SIZE_MIN, fontSize - 1), reason: fontSize <= FONT_SIZE_MIN ? 'Already the smallest size' : null },
    larger: { size: Math.min(FONT_SIZE_MAX, fontSize + 1), reason: fontSize >= FONT_SIZE_MAX ? 'Already the largest size' : null },
  };
}

/**
 * The font size control: decrease, the size as a field that ArrowUp/ArrowDown step, increase. Each end is unavailable, with its reason, at
 * the smallest and largest size.
 *
 * @param props - The size and its setter.
 * @param props.fontSize - Editor font size in px.
 * @param props.setFontSize - Sets the font size; called only with a size inside the allowed range.
 * @returns The three controls in a row.
 */
export function FontSizeStepper({ fontSize, setFontSize }: { fontSize: number; setFontSize: (size: number) => void }) {
  const { smaller, larger } = fontSizeSteps(fontSize);
  return (
    <div className="flex items-center gap-1">
      <IconButton
        size="compact"
        variant="outline"
        label="Decrease font size"
        icon={<Minus />}
        onClick={() => setFontSize(smaller.size)}
        disabledReason={smaller.reason}
      />
      {/* Text rather than `number`, so the caret position is known and the arrows can leave the field at its edges. */}
      <input
        type="text"
        inputMode="numeric"
        role="spinbutton"
        value={fontSize}
        aria-valuenow={fontSize}
        aria-valuemin={FONT_SIZE_MIN}
        aria-valuemax={FONT_SIZE_MAX}
        aria-label="Font size"
        className="h-6 w-11 text-center text-sm border rounded"
        onChange={(event) => {
          const value = Number(event.target.value);
          if (value >= FONT_SIZE_MIN && value <= FONT_SIZE_MAX) setFontSize(value);
        }}
        onKeyDown={(event) => {
          const step = { ArrowUp: larger, ArrowDown: smaller }[event.key];
          if (step === undefined) return;
          event.preventDefault();
          if (step.reason === null) setFontSize(step.size);
        }}
      />
      <IconButton
        size="compact"
        variant="outline"
        label="Increase font size"
        icon={<Plus />}
        onClick={() => setFontSize(larger.size)}
        disabledReason={larger.reason}
      />
    </div>
  );
}

/**
 * Compact editor-settings popover for the toolbar. Each option is marked with a leading icon and laid
 * out as a single icon→control row; the boolean toggles share one row. Kept short so opening it
 * doesn't push the editor canvas down.
 */
export function EditorSettingsPanel({
  fontSize,
  theme,
  softWrap = true,
  minimapEnabled = false,
  blameEnabled = false,
  setFontSize,
  setTheme,
  setSoftWrap,
  setMinimapEnabled,
  setBlameEnabled,
}: EditorSettingsPanelProperties) {
  return (
    <div className="flex flex-col gap-2 p-2.5">
      <div className="flex items-center gap-2">
        <ALargeSmall className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true">
          <title>Font size</title>
        </ALargeSmall>
        <FontSizeStepper fontSize={fontSize} setFontSize={setFontSize} />
      </div>

      <div className="flex items-center gap-2">
        <Palette className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true">
          <title>Theme</title>
        </Palette>
        <Select aria-label="Theme" size="compact" layout="hug" options={THEME_OPTIONS} value={theme} onChange={setTheme} />
      </div>

      {(setSoftWrap !== undefined || setMinimapEnabled !== undefined || setBlameEnabled !== undefined) && (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs text-muted-foreground">
          {setSoftWrap !== undefined && (
            <label className="flex items-center gap-1.5 cursor-pointer">
              <input
                type="checkbox"
                checked={softWrap}
                onChange={(event) => setSoftWrap(event.target.checked)}
                className="h-4 w-4 rounded border"
              />
              <WrapText className="h-3.5 w-3.5" aria-hidden="true" />
              Soft Wrap
            </label>
          )}
          {setMinimapEnabled !== undefined && (
            <label className="flex items-center gap-1.5 cursor-pointer">
              <input
                type="checkbox"
                checked={minimapEnabled}
                onChange={(event) => setMinimapEnabled(event.target.checked)}
                className="h-4 w-4 rounded border"
              />
              <MapIcon className="h-3.5 w-3.5" aria-hidden="true" />
              Text preview
            </label>
          )}
          {setBlameEnabled !== undefined && (
            <label className="flex items-center gap-1.5 cursor-pointer">
              <input
                type="checkbox"
                checked={blameEnabled}
                onChange={(event) => setBlameEnabled(event.target.checked)}
                className="h-4 w-4 rounded border"
              />
              <UserRoundSearch className="h-3.5 w-3.5" aria-hidden="true" />
              Blame
            </label>
          )}
        </div>
      )}
    </div>
  );
}
