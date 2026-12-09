import { NextResponse, type NextRequest } from "next/server";
import { SESSION_COOKIE, authConfig, verifySessionToken } from "@/lib/auth";

/**
 * Every page needs a signed-in session, checked here before anything is served (cached pages included). The
 * sign-in page, the sign-in endpoint, the revalidation hook (which checks its own secret), the logo files under
 * /brand (the sign-in page shows them), /api/version (only the build's commit id, which open pages ask for now and
 * then) and static assets are the only exceptions.
 */
export function proxy(req: NextRequest) {
  const cfg = authConfig();
  if (cfg && verifySessionToken(cfg, req.cookies.get(SESSION_COOKIE)?.value)) return NextResponse.next();

  const target = req.nextUrl.pathname + req.nextUrl.search;
  const url = req.nextUrl.clone();
  url.pathname = "/login";
  url.search = target === "/" ? "" : `?next=${encodeURIComponent(target)}`;
  return NextResponse.redirect(url);
}

export const config = {
  matcher: ["/((?!login|api/session|api/revalidate|api/version|_next/static|_next/image|favicon.ico|icon.png|apple-icon.png|brand/|robots.txt).*)"],
};
