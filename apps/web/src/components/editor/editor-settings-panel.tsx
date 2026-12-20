import { Stepper, StepperValue } from '@/components/ui/stepper';
import { Select } from '@/components/ui/select';
import { ALargeSmall, Palette, WrapText, Map as MapIcon, UserRoundSearch } from 'lucide-react';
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

/** How far Page Up and Page Down move the font size. */
const FONT_SIZE_LARGE_STEP = 5;

/**
 * The font size control: a `Stepper` with the size between its two steps. Each step is unavailable, with its reason,
 * at the smallest and largest size; on the size, ArrowUp/ArrowDown step by 1 and Page Up/Page Down by 5.
 *
 * @param props - The size, its setter and where the control sits.
 * @param props.fontSize - Editor font size in px.
 * @param props.setFontSize - Sets the font size; called only with a size inside the allowed range.
 * @param props.size - The control's height, matching the controls beside it.
 * @returns The decrease button, the size and the increase button in one frame.
 */
export function FontSizeStepper({ fontSize, setFontSize, size = 'compact' }: {
  fontSize: number;
  setFontSize: (size: number) => void;
  size?: 'form' | 'toolbar' | 'compact';
}) {
  const { smaller, larger } = fontSizeSteps(fontSize);
  return (
    <Stepper
      size={size}
      decrease={{ label: 'Decrease font size', onStep: () => setFontSize(smaller.size), disabledReason: smaller.reason }}
      increase={{ label: 'Increase font size', onStep: () => setFontSize(larger.size), disabledReason: larger.reason }}
    >
      <StepperValue
        label="Font size"
        value={fontSize}
        min={FONT_SIZE_MIN}
        max={FONT_SIZE_MAX}
        text={`${fontSize} px`}
        largeStep={FONT_SIZE_LARGE_STEP}
        onChange={setFontSize}
        size={size}
      />
    </Stepper>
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
