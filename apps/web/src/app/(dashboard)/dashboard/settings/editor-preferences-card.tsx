'use client';

import { SegmentedControl } from '@/components/ui/segmented-control';
import type { ComponentType } from 'react';
import {
  ALargeSmall,
  ArrowUpDown,
  Map as MapIcon,
  FileText,
  Palette,
  ShieldCheck,
  SpellCheck,
  WrapText,
} from 'lucide-react';
import { useEditorPreferences, EditorThemeValue } from '@/hooks/use-editor-preferences';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Label } from '@/components/ui/label';
import { Select } from '@/components/ui/select';
import { PreviewStyleControl } from '@/components/preview-style-control';

const FONT_SIZE_OPTIONS = [12, 13, 14, 16, 18, 20].map((size) => ({ value: String(size), label: `${size}px` }));

/**
 * A preference's label with the glyph that stands for it.
 *
 * The icon is decorative in every case: the label beside it says what the setting is, so the glyph is
 * hidden from assistive technology rather than announced — read out, each row would name itself twice.
 *
 * @param properties - The icon component and the label text.
 * @param properties.icon - The glyph to show.
 * @param properties.children - The label text, and any `htmlFor` wiring the caller needs.
 * @returns The label with its icon.
 */
function SettingLabel({ icon: Icon, children }: { icon: ComponentType<{ className?: string }>; children: React.ReactNode }) {
  return (
    <span className="flex items-center gap-2">
      <Icon className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
      {children}
    </span>
  );
}

const EDITOR_THEMES: { value: EditorThemeValue; label: string }[] = [
  { value: 'default', label: 'Default' },
  { value: 'high-contrast', label: 'High Contrast' },
  { value: 'dracula', label: 'Dracula' },
  { value: 'tomorrow', label: 'Tomorrow' },
  { value: 'espresso', label: 'Espresso' },
];

/** Card exposing editor font size, theme, scroll sync, and soft wrap preferences. */
export function EditorPreferencesCard() {
  const {
    fontSize, theme, scrollSyncEnabled, softWrap, previewStyle, spellcheckEnabled, minimapEnabled, privateCommitEmail,
    setFontSize, setTheme, setScrollSyncEnabled, setSoftWrap, setPreviewStyle, setSpellcheckEnabled, setMinimapEnabled, setPrivateCommitEmail,
  } = useEditorPreferences();

  return (
    <Card>
      <CardHeader>
        <CardTitle>Editor Preferences</CardTitle>
        <CardDescription>Customise the behaviour of the document editor.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-5">
        <div className="space-y-1">
          <Label htmlFor="editorFontSize">
            <SettingLabel icon={ALargeSmall}>Font Size</SettingLabel>
          </Label>
          <Select
            id="editorFontSize"
            value={String(fontSize)}
            options={FONT_SIZE_OPTIONS}
            onChange={(size) => setFontSize(Number(size))}
          />
        </div>

        <div className="space-y-1">
          <Label>
            <SettingLabel icon={Palette}>Editor Theme</SettingLabel>
          </Label>
          <SegmentedControl label="Editor theme" size="form" options={EDITOR_THEMES} value={theme} onChange={setTheme} />
        </div>

        <div className="space-y-1">
          <Label>
            <SettingLabel icon={FileText}>Preview Style</SettingLabel>
          </Label>
          <CardDescription>How the AsciiDoc preview renders. Applies only to your view.</CardDescription>
          <PreviewStyleControl value={previewStyle} onChange={setPreviewStyle} ariaLabel="Preview style" />
        </div>

        <div className="space-y-3">
          <div className="flex items-center gap-3">
            <input
              type="checkbox"
              id="scrollSyncEnabled"
              checked={scrollSyncEnabled}
              onChange={(event) => setScrollSyncEnabled(event.target.checked)}
              className="h-4 w-4 rounded border"
            />
            <Label htmlFor="scrollSyncEnabled">
              <SettingLabel icon={ArrowUpDown}>Scroll Sync</SettingLabel>
            </Label>
          </div>
          <div className="flex items-center gap-3">
            <input
              type="checkbox"
              id="softWrap"
              checked={softWrap}
              onChange={(event) => setSoftWrap(event.target.checked)}
              className="h-4 w-4 rounded border"
            />
            <Label htmlFor="softWrap">
              <SettingLabel icon={WrapText}>Soft Wrap</SettingLabel>
            </Label>
          </div>
          <div className="flex items-center gap-3">
            <input
              type="checkbox"
              id="spellcheckEnabled"
              checked={spellcheckEnabled}
              onChange={(event) => setSpellcheckEnabled(event.target.checked)}
              className="h-4 w-4 rounded border"
            />
            <Label htmlFor="spellcheckEnabled">
              <SettingLabel icon={SpellCheck}>Spell Check</SettingLabel>
            </Label>
          </div>
          <CardDescription>
            The spell-check language is configured per project in its settings.
          </CardDescription>
          <div className="flex items-center gap-3">
            <input
              type="checkbox"
              id="minimapEnabled"
              checked={minimapEnabled}
              onChange={(event) => setMinimapEnabled(event.target.checked)}
              className="h-4 w-4 rounded border"
            />
            <Label htmlFor="minimapEnabled">
              <SettingLabel icon={MapIcon}>Text Preview</SettingLabel>
            </Label>
          </div>
          <CardDescription>
            Shows a scaled-down overview of the whole document down the editor&rsquo;s right edge.
          </CardDescription>
          <div className="flex items-center gap-3">
            <input
              type="checkbox"
              id="privateCommitEmail"
              checked={privateCommitEmail}
              onChange={(event) => setPrivateCommitEmail(event.target.checked)}
              className="h-4 w-4 rounded border"
            />
            <Label htmlFor="privateCommitEmail">
              <SettingLabel icon={ShieldCheck}>Privacy-Preserving Commit Email</SettingLabel>
            </Label>
          </div>
          <CardDescription>
            When enabled, git commits you author record a private, non-identifying email instead of
            your account email. Your display name is still shown as usual.
          </CardDescription>
        </div>
      </CardContent>
    </Card>
  );
}
