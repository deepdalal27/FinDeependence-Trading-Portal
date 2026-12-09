import { useSyncExternalStore } from "react";
import { DEFAULT_CHOICE, THEME_BAR, THEME_KEY, isThemeChoice, type Theme, type ThemeChoice } from "./theme";

/**
 * The theme in the browser: read and save the choice, paint it, and hooks that follow it. Imported by client
 * components only (it uses browser storage and React's client hooks).
 */

/** Fired on window after a theme is painted, so canvases and menus can follow. */
export const THEME_EVENT = "fd:theme";
const LIGHT_QUERY = "(prefers-color-scheme: light)";

export function readThemeChoice(): ThemeChoice {
  try {
    const v = localStorage.getItem(THEME_KEY);
    return isThemeChoice(v) ? v : DEFAULT_CHOICE;
  } catch {
    return DEFAULT_CHOICE;
  }
}

export function resolveTheme(choice: ThemeChoice): Theme {
  if (choice !== "system") return choice;
  return typeof matchMedia === "function" && matchMedia(LIGHT_QUERY).matches ? "light" : "dark";
}

/** The theme on screen now (the head script or the last paint set it). */
export function currentTheme(): Theme {
  return document.documentElement.getAttribute("data-theme") === "light" ? "light" : "dark";
}

/** Shows a theme: data-theme on <html> and the colour of the phone browser's bar. */
function paint(theme: Theme) {
  const root = document.documentElement;
  if (root.getAttribute("data-theme") !== theme) root.setAttribute("data-theme", theme);
  for (const m of document.querySelectorAll('meta[name="theme-color"]')) m.setAttribute("content", THEME_BAR[theme]);
  window.dispatchEvent(new Event(THEME_EVENT));
}

type ViewTransitionDoc = Document & { startViewTransition?: (update: () => void) => unknown };

/**
 * Saves a choice on this device and shows it. Where the browser can, the page cross-fades to the new theme in one
 * step (no element changes colour on its own); with reduced motion asked for, it switches at once.
 */
export function saveThemeChoice(choice: ThemeChoice) {
  try {
    localStorage.setItem(THEME_KEY, choice);
  } catch {
    // Private browsing: the theme changes for this visit only.
  }
  const theme = resolveTheme(choice);
  if (theme === currentTheme()) {
    window.dispatchEvent(new Event(THEME_EVENT));
    return;
  }
  const doc = document as ViewTransitionDoc;
  const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
  if (doc.startViewTransition && !still) doc.startViewTransition(() => paint(theme));
  else paint(theme);
}

/**
 * Keeps the page in step when the choice changes elsewhere: another tab of the portal, or the device turning light or
 * dark while "Match my device" is chosen. `onChange` runs after each change.
 */
function subscribe(onChange: () => void) {
  const media = matchMedia(LIGHT_QUERY);
  const follow = () => {
    const theme = resolveTheme(readThemeChoice());
    if (theme !== currentTheme()) paint(theme);
    else onChange();
  };
  const onStorage = (e: StorageEvent) => {
    if (e.key === THEME_KEY || e.key === null) follow();
  };
  window.addEventListener(THEME_EVENT, onChange);
  window.addEventListener("storage", onStorage);
  media.addEventListener("change", follow);
  return () => {
    window.removeEventListener(THEME_EVENT, onChange);
    window.removeEventListener("storage", onStorage);
    media.removeEventListener("change", follow);
  };
}

/** The saved choice (dark until the page has loaded in the browser). */
export function useThemeChoice(): ThemeChoice {
  return useSyncExternalStore(subscribe, readThemeChoice, () => DEFAULT_CHOICE);
}

/** The theme on screen, for drawings that cannot read CSS variables by themselves (canvas charts). */
export function useTheme(): Theme {
  return useSyncExternalStore(subscribe, currentTheme, () => "dark" as Theme);
}
