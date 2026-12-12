import { NextResponse, type NextRequest } from "next/server";
import { ROLE_COOKIE, SESSION_COOKIE, authConfig, readSession } from "@/lib/auth";
import { memberAllowed } from "@/lib/server/member-gate";

/** The owner's own pages and endpoints: an invited member is sent elsewhere. */
const OWNER_ONLY = ["/portfolio", "/watchlists", "/alerts", "/settings", "/api/stockscans"];
const under = (path: string, base: string) => path === base || path.startsWith(`${base}/`);

/**
 * Every page needs a signed-in session, checked here before anything is served (cached pages included). The public
 * pages (welcome, plans, sign-in, invite links), the sign-in and invite endpoints, the revalidation hook (which checks
 * its own secret), the logo files under /brand, /api/version (only the build's commit id) and static assets are the
 * only exceptions (see `config.matcher`).
 *
 * The owner may open everything. An invited member may open the research pages and the account page; a member whose
 * access was turned off, or whose password changed since the session began, is signed out here.
 */
export async function proxy(req: NextRequest) {
  const path = req.nextUrl.pathname;
  const cfg = authConfig();
  const session = cfg ? readSession(cfg, req.cookies.get(SESSION_COOKIE)?.value) : null;

  if (session?.kind === "owner") {
    if (under(path, "/account")) return redirect(req, "/settings");
    return NextResponse.next();
  }

  if (session?.kind === "member") {
    let allowed = false;
    try {
      allowed = await memberAllowed(session.memberId, session.issuedAt);
    } catch (e) {
      console.error("[auth] member check failed:", e instanceof Error ? e.name : "");
      return redirect(req, "/login?error=unavailable");
    }
    if (!allowed) {
      const res = redirect(req, "/login?error=ended");
      res.cookies.delete(SESSION_COOKIE);
      res.cookies.delete(ROLE_COOKIE);
      return res;
    }
    if (OWNER_ONLY.some((base) => under(path, base))) {
      if (path.startsWith("/api/")) return NextResponse.json({ error: "Only the portal's owner can use this." }, { status: 403 });
      return redirect(req, under(path, "/settings") ? "/account" : "/");
    }
    return NextResponse.next();
  }

  // Signed out: the home page leads to the welcome page, everything else to sign-in and back.
  if (path === "/") return redirect(req, "/welcome");
  const target = path + req.nextUrl.search;
  return redirect(req, `/login?next=${encodeURIComponent(target)}`);
}

function redirect(req: NextRequest, to: string) {
  const url = req.nextUrl.clone();
  const [pathname, search = ""] = to.split("?");
  url.pathname = pathname!;
  url.search = search ? `?${search}` : "";
  return NextResponse.redirect(url);
}

export const config = {
  matcher: [
    "/((?!login|welcome|plans|invite/|api/session|api/invite|api/revalidate|api/version|_next/static|_next/image|favicon.ico|icon.png|apple-icon.png|brand/|robots.txt).*)",
  ],
};
