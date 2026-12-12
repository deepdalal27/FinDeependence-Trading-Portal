import type { Metadata, Viewport } from "next";
import localFont from "next/font/local";
import type { ReactNode } from "react";
import { ROLE_SCRIPT, THEME_BAR, THEME_SCRIPT } from "@/lib/theme";
import "./globals.css";

/** Subsets made for this app; how and why is in fonts/README.md. */
const text = localFont({
  src: "./fonts/inter-text.woff2",
  weight: "100 900",
  style: "normal",
  display: "swap",
  variable: "--ff-text",
  fallback: ["ui-sans-serif", "system-ui", "Segoe UI", "Arial"],
});

const display = localFont({
  src: "./fonts/bricolage-display.woff2",
  weight: "500 800",
  style: "normal",
  display: "swap",
  variable: "--ff-display",
  fallback: ["ui-sans-serif", "system-ui", "Segoe UI", "Arial"],
});

export const metadata: Metadata = {
  title: { default: "FinDeependence", template: "%s | FinDeependence" },
  description: "Private research terminal for Indian equities: market mood, sectors, trade ideas and the evidence behind them. Paper trading only.",
  robots: { index: false, follow: false },
  applicationName: "FinDeependence",
  appleWebApp: { title: "FinDeependence", statusBarStyle: "black-translucent" },
};

// The bar colour is the dark theme's; the theme script switches it for a light-theme reader.
export const viewport: Viewport = { themeColor: THEME_BAR.dark, colorScheme: "dark light", width: "device-width", initialScale: 1, viewportFit: "cover" };

/**
 * The server always sends the dark theme; the script in the head swaps in the reader's saved theme before the first
 * paint (lib/theme.ts), which is why <html> may differ from what React rendered (suppressHydrationWarning).
 */
export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en-IN" data-theme="dark" className={`${text.variable} ${display.variable}`} suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_SCRIPT }} />
        <script dangerouslySetInnerHTML={{ __html: ROLE_SCRIPT }} />
      </head>
      <body className="antialiased">{children}</body>
    </html>
  );
}
