/**
 * Telling a page that stays open all day that a newer version of the portal is live. An open page keeps the look and
 * code it loaded with until it reloads: links reload it by themselves once Next sees that the build changed, but a
 * page nobody clicks on would not. UpdateNotice asks /api/version now and then and offers a reload.
 */

/**
 * The build this code came from: next.config sets it at build time (Vercel's commit id, or FD_BUILD in CI and local
 * checks). Empty where there is none, which turns the check off.
 */
export const BUILD_ID: string = process.env.FD_BUILD ?? "";

/** An open page asks which build is live this long after it loads, then this often while it is visible. */
export const UPDATE_FIRST_CHECK_MS = 5_000;
export const UPDATE_CHECK_MS = 10 * 60_000;
/** Coming back to the page asks again, but not sooner than this after the last ask. */
export const UPDATE_MIN_GAP_MS = 60_000;

/** True when the live build is another one than the page's, so reloading would bring the page up to date. */
export function liveBuildDiffers(page: string, live: unknown): boolean {
  return page !== "" && typeof live === "string" && live !== "" && live !== page;
}

/** The build named by an /api/version answer, or null for anything else (a sign-in page, an error page). */
export function buildOf(body: unknown): string | null {
  if (typeof body !== "object" || body === null) return null;
  const build = (body as { build?: unknown }).build;
  return typeof build === "string" ? build : null;
}
