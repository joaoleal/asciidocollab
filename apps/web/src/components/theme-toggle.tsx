'use client';

import { useEffect, useState } from 'react';
import { Moon, Sun } from 'lucide-react';
import { useTheme, type Theme } from '@/hooks/use-theme';
import { IconButton } from '@/components/ui/button';

interface ThemeToggleProperties {
  /**
   * The stored theme preference from the server-loaded profile. Passing it lets
   * `useTheme` seed its state without a redundant `/auth/me` round-trip.
   */
  initialTheme?: Theme;
}

/**
 * Compact icon button that flips the application colour theme between light and
 * dark. Reuses the shared `useTheme` hook so it stays in sync with the settings
 * page; it does not own any theme state of its own.
 */
export function ThemeToggle({ initialTheme }: ThemeToggleProperties) {
  const { resolvedTheme, setTheme } = useTheme(initialTheme);
  // The resolved theme depends on matchMedia / the persisted preference, neither
  // of which is known during SSR — so the server always renders the light-mode
  // (Moon) variant. Defer reflecting the real theme until after mount to keep the
  // first client render identical to the server and avoid a hydration mismatch.
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  const isDark = mounted && resolvedTheme === 'dark';
  const label = isDark ? 'Switch to light theme' : 'Switch to dark theme';

  return (
    <IconButton
      size="toolbar"
      label={label}
      icon={isDark ? <Sun /> : <Moon />}
      onClick={() => setTheme(isDark ? 'light' : 'dark')}
    />
  );
}
