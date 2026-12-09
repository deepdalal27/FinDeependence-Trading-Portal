import type { Metadata, Viewport } from "next";
import localFont from "next/font/local";
import type { ReactNode } from "react";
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

export const viewport: Viewport = { themeColor: "#0a111d", colorScheme: "dark", width: "device-width", initialScale: 1, viewportFit: "cover" };

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en-IN" className={`${text.variable} ${display.variable}`}>
      <body className="antialiased">{children}</body>
    </html>
  );
}
