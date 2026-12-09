import path from "node:path";
import type { NextConfig } from "next";

const isDev = process.env.NODE_ENV === "development";

/**
 * Which build this is, so a page left open since an earlier one can offer a reload (components/UpdateNotice.tsx).
 * Vercel names the commit; FD_BUILD stands in for it in CI and local checks. Empty turns the check off.
 */
const build = process.env.VERCEL_GIT_COMMIT_SHA || process.env.FD_BUILD || "";

/**
 * Static pages (rebuilt at most hourly) need a policy without nonces; scripts stay same-origin. The charts draw on
 * canvas and the fonts are bundled, so nothing loads from another origin.
 */
const csp = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline'${isDev ? " 'unsafe-eval'" : ""}`,
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' blob: data:",
  "font-src 'self'",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
  ...(isDev ? [] : ["upgrade-insecure-requests"]),
].join("; ");

const config: NextConfig = {
  // The workspace packages ship TypeScript source.
  transpilePackages: ["@fd/core", "@fd/data", "@fd/db", "@fd/quant"],
  serverExternalPackages: ["pg"],
  // The monorepo root, so the server bundle traces the workspace packages.
  outputFileTracingRoot: path.join(__dirname, "..", ".."),
  poweredByHeader: false,
  // Inlined at build time, in the server code and the browser's alike (lib/update.ts).
  env: { FD_BUILD: build },
  reactStrictMode: true,
  typedRoutes: true,
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "Content-Security-Policy", value: csp },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "same-origin" },
          { key: "X-Frame-Options", value: "DENY" },
          { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), payment=()" },
          // A private tool: never in search results.
          { key: "X-Robots-Tag", value: "noindex, nofollow" },
          ...(isDev ? [] : [{ key: "Strict-Transport-Security", value: "max-age=31536000" }]),
        ],
      },
    ];
  },
};

export default config;
