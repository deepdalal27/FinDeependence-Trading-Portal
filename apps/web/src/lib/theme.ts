/**
 * The portal's two themes and the choice saved on each device. Plain data and a script string: the root layout (a
 * server component) puts the script in the page's head, and the browser helpers live in theme-client.ts.
 *
 * The choice stays in this browser's storage, so a phone can be light while a desktop stays dark; nothing about it
 * is sent to the server or the database.
 */
export type Theme = "dark" | "light";
/** "system" follows the device: light or dark as the phone or computer is set, switching when it does. */
export type ThemeChoice = Theme | "system";

export const THEME_KEY = "fd:theme";
/** Dark is the portal's first design; a device with nothing saved starts there. */
export const DEFAULT_CHOICE: ThemeChoice = "dark";

/** The page background of each theme (globals.css), for the browser's own bar on phones (meta theme-color). */
export const THEME_BAR: Record<Theme, string> = { dark: "#0a111d", light: "#eaeef3" };

export const isThemeChoice = (v: unknown): v is ThemeChoice => v === "dark" || v === "light" || v === "system";

/**
 * Runs in the head while the page is parsed, before anything is painted: reads the saved choice and sets
 * data-theme on <html> (the server always sends "dark"), so a light-theme reader never sees a dark flash. Any failure,
 * such as storage blocked in private browsing, leaves the dark theme.
 */
export const THEME_SCRIPT = `(function(){try{var c=localStorage.getItem(${JSON.stringify(THEME_KEY)}),t=c==="light"||(c==="system"&&matchMedia("(prefers-color-scheme: light)").matches)?"light":"dark",m=document.querySelector('meta[name="theme-color"]');document.documentElement.setAttribute("data-theme",t);if(m)m.setAttribute("content",t==="light"?${JSON.stringify(THEME_BAR.light)}:${JSON.stringify(THEME_BAR.dark)})}catch(e){}})()`;

/**
 * Marks an invited member's page (<html data-role="member">) from the role cookie before the first paint, so menus
 * hide the owner's tools without a flash (lib/auth.ts, ROLE_COOKIE). Display only: access is checked on the server.
 */
export const ROLE_SCRIPT = `(function(){try{if(/(?:^|;\\s*)fd_role=member(?:;|$)/.test(document.cookie))document.documentElement.setAttribute("data-role","member")}catch(e){}})()`;

/** Whether this page is an invited member's (browser only). */
export const isMemberPage = () => typeof document !== "undefined" && document.documentElement.getAttribute("data-role") === "member";

/** The choices as the theme menu and Settings offer them. */
export const THEME_OPTIONS: Array<{ value: ThemeChoice; label: string; hint: string }> = [
  { value: "dark", label: "Dark", hint: "Easier on the eyes in dim rooms and at night." },
  { value: "light", label: "Light", hint: "Easier to read in bright rooms and daylight." },
  { value: "system", label: "Match my device", hint: "Light or dark as your phone or computer is set, changing when it does." },
];
