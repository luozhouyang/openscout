import { useSyncExternalStore } from 'react';

export type ThemePreference = 'system' | 'light' | 'dark';

export interface UiState {
  theme: ThemePreference;
}

const THEME_STORAGE_KEY = 'pi-theme';
const listeners = new Set<() => void>();

function readThemePreference(): ThemePreference {
  if (typeof window === 'undefined') {
    return 'system';
  }
  try {
    const stored = window.localStorage.getItem(THEME_STORAGE_KEY);
    if (stored === 'light' || stored === 'dark' || stored === 'system') {
      return stored;
    }
  } catch {
    // Storage can be unavailable in hardened/private contexts; fall back to the OS.
  }
  return 'system';
}

let state: UiState = { theme: readThemePreference() };

function emit(): void {
  for (const listener of listeners) {
    listener();
  }
}

function persistTheme(theme: ThemePreference): void {
  if (typeof window === 'undefined') {
    return;
  }
  try {
    window.localStorage.setItem(THEME_STORAGE_KEY, theme);
  } catch {
    // Persisting is best effort; the in-memory preference still applies.
  }
}

function systemPrefersDark(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false;
  }
  return window.matchMedia('(prefers-color-scheme: dark)').matches;
}

/** Resolve a preference to the concrete scheme currently in effect. */
export function resolveTheme(theme: ThemePreference = state.theme): 'light' | 'dark' {
  if (theme === 'system') {
    return systemPrefersDark() ? 'dark' : 'light';
  }
  return theme;
}

/**
 * Toggle the `dark` class on `<html>` so Tailwind's dark variant and the
 * shared design tokens both follow the preference (default: OS preference).
 */
export function applyTheme(theme: ThemePreference = state.theme): void {
  if (typeof document === 'undefined') {
    return;
  }
  const resolved = resolveTheme(theme);
  const root = document.documentElement;
  root.classList.toggle('dark', resolved === 'dark');
  root.style.colorScheme = resolved;
  root.dataset.theme = theme;
}

export function getUiState(): UiState {
  return state;
}

export function setTheme(theme: ThemePreference): void {
  if (state.theme === theme) {
    return;
  }
  state = { ...state, theme };
  persistTheme(theme);
  applyTheme(theme);
  emit();
}

/** Toggle to the opposite resolved scheme so the first click is always visible. */
export function cycleTheme(): void {
  const next: ThemePreference = resolveTheme(state.theme) === 'dark' ? 'light' : 'dark';
  setTheme(next);
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useUiStore(): UiState {
  return useSyncExternalStore(subscribe, getUiState, getUiState);
}

export function useTheme(): ThemePreference {
  return useUiStore().theme;
}
