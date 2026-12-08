import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import "@fontsource/barlow/400.css";
import "@fontsource/barlow/500.css";
import "@fontsource/barlow/600.css";
import "@fontsource/barlow-semi-condensed/500.css";
import "@fontsource/barlow-semi-condensed/600.css";
import "./globals.css";

export const metadata: Metadata = {
  title: { default: "FinDeependence", template: "%s | FinDeependence" },
  description: "Private research terminal for Indian equities: market regime, sectors, signals and their evidence. Paper trading only.",
  robots: { index: false, follow: false },
};

export const viewport: Viewport = { themeColor: "#0d1320", colorScheme: "dark", width: "device-width", initialScale: 1 };

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en-IN">
      <body className="antialiased">{children}</body>
    </html>
  );
}
