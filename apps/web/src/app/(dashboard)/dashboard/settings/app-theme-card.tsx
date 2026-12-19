'use client';

import { SegmentedControl, type SegmentedOption } from '@/components/ui/segmented-control';
import { Moon, MonitorCog, Sun } from 'lucide-react';
import { useTheme, type Theme } from '@/hooks/use-theme';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';

const THEME_OPTIONS: SegmentedOption<Theme>[] = [
  { value: 'light', label: 'Light', icon: <Sun /> },
  { value: 'dark', label: 'Dark', icon: <Moon /> },
  { value: 'system', label: 'Auto', icon: <MonitorCog /> },
];

/** Card allowing the user to choose between light, dark, and system application themes. */
export function AppThemeCard() {
  const { theme, setTheme } = useTheme();

  return (
    <Card>
      <CardHeader>
        <CardTitle>Application Theme</CardTitle>
        <CardDescription>Choose how AsciiDoCollab looks to you.</CardDescription>
      </CardHeader>
      <CardContent>
        <SegmentedControl label="Application theme" size="form" options={THEME_OPTIONS} value={theme} onChange={setTheme} />
      </CardContent>
    </Card>
  );
}
