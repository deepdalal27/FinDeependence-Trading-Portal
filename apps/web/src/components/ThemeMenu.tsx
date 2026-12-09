"use client";

import type { CSSProperties, MouseEvent } from "react";
import { THEME_OPTIONS, type ThemeChoice } from "@/lib/theme";
import { saveThemeChoice, useThemeChoice } from "@/lib/theme-client";
import { NavIcon, type IconName } from "./icons";

const ICON: Record<ThemeChoice, IconName> = { dark: "moon", light: "sun", system: "device" };
const LABEL: Record<ThemeChoice, string> = { dark: "Dark", light: "Light", system: "Match my device" };
const MENU_ID = "theme-menu";

/** A click with a pointer closes the menu; arrow keys move through the choices and leave it open. */
const closeOnPointer = (e: MouseEvent) => {
  if (e.detail > 0) document.getElementById(MENU_ID)?.hidePopover();
};

/**
 * The theme button in the top bar: a sun in the light theme, a moon in the dark one (drawn by CSS from the theme on
 * screen, so it is right before the page's script loads). It opens the three choices as radio buttons.
 */
export function ThemeMenu() {
  const choice = useThemeChoice();
  return (
    <>
      <button
        type="button"
        popoverTarget={MENU_ID}
        aria-label={`Theme: ${LABEL[choice]}`}
        title="Theme: light or dark"
        className="grid h-10 w-10 place-items-center rounded-lg text-ink-2 transition-colors hover:bg-raised hover:text-ink"
        style={{ anchorName: "--theme-menu" } as CSSProperties}
      >
        <NavIcon name="moon" size={20} className="light:hidden" />
        <NavIcon name="sun" size={21} className="hidden light:block" />
      </button>
      <div id={MENU_ID} popover="auto" className="menu-pop" style={{ positionAnchor: "--theme-menu" } as CSSProperties}>
        <fieldset>
          <legend className="px-2 pt-0.5 pb-2 font-display text-[15px] font-semibold text-ink">Theme</legend>
          <div className="space-y-0.5">
            {THEME_OPTIONS.map((o) => (
              <label
                key={o.value}
                className="flex cursor-pointer items-start gap-3 rounded-control px-2 py-2.5 transition-colors hover:bg-raised has-checked:bg-raised has-focus-visible:outline-2 has-focus-visible:outline-gold"
              >
                <input
                  type="radio"
                  name="theme-menu-choice"
                  value={o.value}
                  checked={choice === o.value}
                  onChange={() => saveThemeChoice(o.value)}
                  onClick={closeOnPointer}
                  className="peer sr-only"
                />
                <NavIcon name={ICON[o.value]} size={19} className="mt-0.5 text-ink-3 peer-checked:text-gold" />
                <span className="min-w-0 flex-1">
                  <span className="block text-sm font-medium text-ink">{o.label}</span>
                  <span className="mt-0.5 block text-2xs text-ink-3">{o.hint}</span>
                </span>
                <NavIcon name="check" size={17} className="invisible mt-0.5 text-gold peer-checked:visible" />
              </label>
            ))}
          </div>
        </fieldset>
        <p className="mt-2 border-t border-line px-2 pt-2.5 text-2xs text-ink-3">Saved on this device only, so a phone and a computer can differ.</p>
      </div>
    </>
  );
}

/** The colours each preview is drawn in (globals.css): the Settings cards show a theme without switching to it. */
const PREVIEW = {
  dark: { bg: "#0a111d", side: "#0c1523", panel: "#0f1828", line: "#2b3b58", ink: "#e6ecf3", ink3: "#8592a8", teal: "#7fd3d6", gold: "#d2b06a" },
  light: { bg: "#eaeef3", side: "#f1f4f8", panel: "#f9fafc", line: "#bcc7d3", ink: "#1a2431", ink3: "#566374", teal: "#0e7680", gold: "#dcae48" },
} as const;

function Miniature({ theme, className = "" }: { theme: "dark" | "light"; className?: string }) {
  const c = PREVIEW[theme];
  return (
    <svg viewBox="0 0 300 84" preserveAspectRatio="xMinYMid slice" aria-hidden="true" className={`block h-full w-full ${className}`}>
      <rect width="300" height="84" fill={c.bg} />
      <rect width="58" height="84" fill={c.side} />
      <rect x="12" y="14" width="30" height="5" rx="2.5" fill={c.ink} />
      <rect x="12" y="30" width="24" height="4" rx="2" fill={c.gold} />
      <rect x="12" y="41" width="30" height="4" rx="2" fill={c.ink3} />
      <rect x="12" y="52" width="20" height="4" rx="2" fill={c.ink3} />
      <rect x="72" y="12" width="216" height="62" rx="7" fill={c.panel} stroke={c.line} strokeWidth="0.8" />
      <rect x="84" y="22" width="54" height="5" rx="2.5" fill={c.ink} />
      <rect x="84" y="32" width="86" height="4" rx="2" fill={c.ink3} />
      <polyline points="84,64 118,52 146,57 184,42 220,45 270,30" fill="none" stroke={c.teal} strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />
      <circle cx="270" cy="30" r="3" fill={c.teal} />
    </svg>
  );
}

/** The theme choices as cards with a small drawing of each, for the Settings page. */
export function ThemeChoices() {
  const choice = useThemeChoice();
  return (
    <fieldset>
      <legend className="sr-only">Theme</legend>
      <div className="grid gap-3 sm:grid-cols-3">
        {THEME_OPTIONS.map((o) => (
          <label
            key={o.value}
            className="group flex cursor-pointer flex-col overflow-hidden rounded-panel border border-line-strong bg-well transition-colors hover:border-gold/60 has-checked:border-gold has-checked:shadow-[0_0_0_1px_var(--color-gold)] has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-gold"
          >
            <input type="radio" name="theme-choice" value={o.value} checked={choice === o.value} onChange={() => saveThemeChoice(o.value)} className="peer sr-only" />
            <span className="relative block h-[84px] border-b border-line">
              {o.value === "system" ? (
                <>
                  <Miniature theme="light" className="absolute inset-0" />
                  <span className="absolute inset-0 [clip-path:polygon(64%_0,100%_0,100%_100%,44%_100%)]">
                    <Miniature theme="dark" />
                  </span>
                </>
              ) : (
                <Miniature theme={o.value} />
              )}
            </span>
            <span className="flex items-start gap-2.5 px-3.5 py-3">
              <NavIcon name={ICON[o.value]} size={18} className="mt-px text-ink-3 group-has-checked:text-gold" />
              <span className="min-w-0 flex-1">
                <span className="block text-sm font-medium text-ink">{o.label}</span>
                <span className="mt-0.5 block text-2xs text-ink-3">{o.hint}</span>
              </span>
            </span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}
