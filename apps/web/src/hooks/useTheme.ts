import { useCallback, useEffect, useState } from 'react';

/**
 * The theme.
 *
 * The dashboard ships both a dark and a light theme. The choice is stored in
 * `localStorage` and falls back to the operating system's preference, so a
 * first-time visitor gets whatever they expect without being asked.
 */

/** The themes the dashboard offers. */
export type Theme = 'dark' | 'light';

/** Where the chosen theme is stored. */
const STORAGE_KEY = 'lablens.theme';

/** The system preference, when it can be read. */
function systemTheme(): Theme {
  if (typeof window === 'undefined' || !window.matchMedia) return 'dark';
  return window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
}

/** The stored theme, when there is one. */
function storedTheme(): Theme | null {
  if (typeof window === 'undefined') return null;
  try {
    const value = window.localStorage.getItem(STORAGE_KEY);
    return value === 'dark' || value === 'light' ? value : null;
  } catch {
    // A browser with storage disabled still gets a working theme.
    return null;
  }
}

/** The theme the dashboard starts in. */
export function initialTheme(): Theme {
  return storedTheme() ?? systemTheme();
}

/** Applies a theme to the document root. */
export function applyTheme(theme: Theme): void {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  root.classList.toggle('dark', theme === 'dark');
  root.style.colorScheme = theme;
}

/** Reads and sets the theme. */
export function useTheme(): { theme: Theme; setTheme: (theme: Theme) => void; toggle: () => void } {
  const [theme, setThemeState] = useState<Theme>(initialTheme);

  useEffect(() => {
    applyTheme(theme);
    try {
      window.localStorage.setItem(STORAGE_KEY, theme);
    } catch {
      // A browser with storage disabled still gets a working theme.
    }
  }, [theme]);

  const setTheme = useCallback((next: Theme) => {
    setThemeState(next);
  }, []);

  const toggle = useCallback(() => {
    setThemeState((current) => (current === 'dark' ? 'light' : 'dark'));
  }, []);

  return { theme, setTheme, toggle };
}
