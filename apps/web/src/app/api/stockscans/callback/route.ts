import { NextResponse, type NextRequest } from "next/server";
import { authConfig } from "@/lib/auth";
import { getDb } from "@/lib/server/db";
import { hasSession } from "@/lib/server/session";
import { PENDING_COOKIE, PENDING_COOKIE_PATH, finishConnect } from "@/lib/server/stockscans";
import type { ConnectOutcome } from "@/lib/stockscans";

export const dynamic = "force-dynamic";

/**
 * Where StockScans sends the user back after they allow (or refuse) access. The sign-in in progress is checked
 * against its sealed cookie (state, PKCE verifier) before the code is exchanged; the user lands back in Settings.
 */
export async function GET(req: NextRequest) {
  const done = (outcome: ConnectOutcome) => {
    const res = NextResponse.redirect(new URL(`/settings?stockscans=${outcome}#stockscans`, req.nextUrl), 303);
    res.cookies.set(PENDING_COOKIE, "", { path: PENDING_COOKIE_PATH, maxAge: 0 });
    return res;
  };
  if (!(await hasSession())) return NextResponse.redirect(new URL("/login?next=%2Fsettings", req.nextUrl), 303);
  const cfg = authConfig();
  const db = getDb();
  if (!cfg || !db) return done("unavailable");
  const q = req.nextUrl.searchParams;
  try {
    const outcome = await finishConnect(
      { db, secret: cfg.secret },
      { code: q.get("code"), state: q.get("state"), iss: q.get("iss"), error: q.get("error") },
      req.cookies.get(PENDING_COOKIE)?.value,
    );
    return done(outcome);
  } catch (e) {
    console.error("[stockscans] callback failed:", (e as Error).message.slice(0, 200));
    return done("failed");
  }
}
