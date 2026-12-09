import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { THEME_BAR, THEME_KEY, THEME_OPTIONS, THEME_SCRIPT, isThemeChoice } from "./theme";

/** Runs the head script against a stand-in browser and returns the theme it set (null: none set). */
function runScript({ saved, systemLight = false, storageThrows = false }: { saved?: string | null; systemLight?: boolean; storageThrows?: boolean }) {
  const attrs: Record<string, string> = {};
  const meta = { content: THEME_BAR.dark, setAttribute: (_: string, v: string) => (meta.content = v) };
  const localStorage = {
    getItem: (k: string) => {
      if (storageThrows) throw new Error("SecurityError");
      return k === THEME_KEY ? (saved ?? null) : null;
    },
  };
  const matchMedia = (q: string) => ({ matches: q.includes("light") && systemLight });
  const document = {
    documentElement: { setAttribute: (k: string, v: string) => (attrs[k] = v) },
    querySelector: (sel: string) => (sel.includes("theme-color") ? meta : null),
  };
  new Function("localStorage", "matchMedia", "document", THEME_SCRIPT)(localStorage, matchMedia, document);
  return { theme: attrs["data-theme"] ?? null, bar: meta.content };
}

describe("the head script that applies the saved theme", () => {
  it("keeps dark when nothing is saved or the value is unknown", () => {
    expect(runScript({ saved: null }).theme).toBe("dark");
    expect(runScript({ saved: "sepia" }).theme).toBe("dark");
  });

  it("applies a saved light or dark theme, and the phone bar colour with it", () => {
    expect(runScript({ saved: "light" })).toEqual({ theme: "light", bar: THEME_BAR.light });
    expect(runScript({ saved: "dark", systemLight: true })).toEqual({ theme: "dark", bar: THEME_BAR.dark });
  });

  it("follows the device for 'system'", () => {
    expect(runScript({ saved: "system", systemLight: true }).theme).toBe("light");
    expect(runScript({ saved: "system", systemLight: false }).theme).toBe("dark");
  });

  it("never throws when storage is blocked, leaving the dark page as sent", () => {
    expect(() => runScript({ storageThrows: true })).not.toThrow();
    expect(runScript({ storageThrows: true }).theme).toBeNull();
  });

  it("offers exactly the choices it understands", () => {
    expect(THEME_OPTIONS.map((o) => o.value)).toEqual(["dark", "light", "system"]);
    expect(THEME_OPTIONS.every((o) => isThemeChoice(o.value))).toBe(true);
  });
});

// ---------------------------------------------------------------- the palettes in globals.css

const css = readFileSync(join(__dirname, "..", "app", "globals.css"), "utf8");

function tokens(block: string): Record<string, string> {
  return Object.fromEntries([...block.matchAll(/--color-([a-z0-9-]+):\s*(#[0-9a-f]{6}(?:[0-9a-f]{2})?)\s*;/gi)].map((m) => [m[1]!, m[2]!.toLowerCase()]));
}

const block = (start: RegExp) => {
  const at = css.search(start);
  expect(at, String(start)).toBeGreaterThanOrEqual(0);
  return css.slice(at, css.indexOf("}", at));
};

const dark = tokens(block(/@theme\s*\{/));
const light = { ...dark, ...tokens(block(/:root\[data-theme="light"\]\s*\{/)) };

const rgb = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255) as [number, number, number];
const alphaOf = (hex: string) => (hex.length === 9 ? parseInt(hex.slice(7, 9), 16) / 255 : 1);
/** A colour with transparency, laid over an opaque one. */
const over = (top: string, under: string) => {
  const a = alphaOf(top);
  const t = rgb(top);
  const u = rgb(under);
  return `#${t.map((c, i) => Math.round((a * c + (1 - a) * u[i]!) * 255).toString(16).padStart(2, "0")).join("")}`;
};
const luminance = (hex: string) => {
  const [r, g, b] = rgb(hex).map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const contrast = (a: string, b: string) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
};

describe.each([
  ["dark", dark],
  ["light", light],
] as const)("the %s palette", (_name, t) => {
  const surfaces = ["bg", "well", "panel", "raised", "side"] as const;

  it("defines every colour the components use", () => {
    for (const k of ["bg", "well", "panel", "raised", "side", "line", "line-strong", "scrim", "ink", "ink-2", "ink-3", "gold", "gold-fill", "gold-fill-hover", "on-gold", "teal", "leaf", "up", "down", "on-up", "on-down", "hold", "warn", "info", "ma20", "ma50", "ma200"])
      expect(t[k], k).toMatch(/^#[0-9a-f]{6}$/);
  });

  it("keeps every text colour at 4.5:1 or more on every surface", () => {
    for (const ink of ["ink", "ink-2", "ink-3"]) for (const s of surfaces) expect(contrast(t[ink]!, t[s]!), `${ink} on ${s}`).toBeGreaterThanOrEqual(4.5);
  });

  it("keeps the signal colours readable on panels and on their own soft fills", () => {
    for (const k of ["up", "down", "gold", "warn", "info", "hold"]) {
      expect(contrast(t[k]!, t.panel!), `${k} on panel`).toBeGreaterThanOrEqual(4.5);
      expect(contrast(t[k]!, t.bg!), `${k} on bg`).toBeGreaterThanOrEqual(4.5);
      const soft = t[`${k}-soft`];
      if (soft) expect(contrast(t[k]!, over(soft, t.panel!)), `${k} on ${k}-soft`).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("keeps text on solid fills readable (buttons, badges, strong calls)", () => {
    expect(contrast(t["on-gold"]!, t["gold-fill"]!)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(t["on-gold"]!, t["gold-fill-hover"]!)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(t["on-up"]!, t.up!)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(t["on-down"]!, t.down!)).toBeGreaterThanOrEqual(4.5);
  });

  it("is easy on the eyes: no pure black or white surface, and body text a step below the maximum", () => {
    for (const s of surfaces) expect(["#000000", "#ffffff"], s).not.toContain(t[s]);
    expect(contrast(t.ink!, t.panel!)).toBeLessThan(16);
  });
});

it("tells the phone browser the same background as each theme's page", () => {
  expect(THEME_BAR.dark).toBe(dark.bg);
  expect(THEME_BAR.light).toBe(light.bg);
});
