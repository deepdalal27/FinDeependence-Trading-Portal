import { NextResponse, type NextRequest } from "next/server";
import { SESSION_COOKIE, SESSION_DAYS, authConfig, createSessionToken, passwordMatches, safeNextPath } from "@/lib/auth";

export const dynamic = "force-dynamic";

/** Every failed attempt waits this long: a slow guess rate on top of a long password. */
const FAILURE_DELAY_MS = 1_000;

/** Browsers send Origin with every form POST; a post from another site is refused. */
function sameOrigin(req: NextRequest): boolean {
  const origin = req.headers.get("origin");
  const host = req.headers.get("x-forwarded-host") ?? req.headers.get("host");
  if (!origin || !host) return false;
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

/** Sign in (password) or sign out (intent=logout), from the plain forms on the sign-in page and in the menu. */
export async function POST(req: NextRequest) {
  if (!sameOrigin(req)) return new NextResponse("Cross-site request refused", { status: 403 });
  const form = await req.formData();
  const to = (path: string) => NextResponse.redirect(new URL(path, req.nextUrl), 303);

  if (form.get("intent") === "logout") {
    const res = to("/login?signedOut=1");
    res.cookies.delete(SESSION_COOKIE);
    return res;
  }

  const next = safeNextPath(String(form.get("next") ?? "/"));
  const cfg = authConfig();
  if (!cfg) return to("/login?error=config");
  if (!passwordMatches(cfg, String(form.get("password") ?? ""))) {
    await new Promise((r) => setTimeout(r, FAILURE_DELAY_MS));
    console.warn("[auth] failed sign-in attempt");
    return to(`/login?error=password${next === "/" ? "" : `&next=${encodeURIComponent(next)}`}`);
  }
  const res = to(next);
  res.cookies.set(SESSION_COOKIE, createSessionToken(cfg), {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: SESSION_DAYS * 86_400,
  });
  return res;
}
