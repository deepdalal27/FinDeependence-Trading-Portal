import { NextResponse, type NextRequest } from "next/server";
import { authConfig } from "@/lib/auth";
import { getDb } from "@/lib/server/db";
import { sameOrigin } from "@/lib/server/request";
import { hasSession } from "@/lib/server/session";
import { PENDING_COOKIE, PENDING_COOKIE_PATH, PENDING_MAX_AGE_S, StockScansError, beginConnect } from "@/lib/server/stockscans";
import type { ConnectStart } from "@/lib/stockscans";

export const dynamic = "force-dynamic";

const answer = (body: ConnectStart, status = 200) => NextResponse.json(body, { status, headers: { "Cache-Control": "private, no-store" } });

/**
 * "Connect StockScans" in Settings: returns StockScans' sign-in address, which the button opens (a form whose answer
 * redirected there would be stopped by the portal's form-action policy). StockScans sends the user back to
 * /api/stockscans/callback.
 */
export async function POST(req: NextRequest) {
  if (!sameOrigin(req)) return answer({ outcome: "failed" }, 403);
  if (!(await hasSession())) return answer({ outcome: "signed_out" }, 401);
  const cfg = authConfig();
  const db = getDb();
  if (!cfg || !db) return answer({ outcome: "unavailable" }, 503);
  try {
    const redirectUri = new URL("/api/stockscans/callback", req.nextUrl.origin).href;
    const { url, cookie } = await beginConnect({ db, secret: cfg.secret }, redirectUri);
    const res = answer({ url });
    res.cookies.set(PENDING_COOKIE, cookie, {
      httpOnly: true,
      secure: process.env.NODE_ENV === "production",
      sameSite: "lax",
      path: PENDING_COOKIE_PATH,
      maxAge: PENDING_MAX_AGE_S,
    });
    return res;
  } catch (e) {
    if (!(e instanceof StockScansError)) console.error("[stockscans] connect failed:", (e as Error).message.slice(0, 200));
    if (e instanceof StockScansError && e.problem === "refused") return answer({ outcome: "refused", detail: e.message }, 403);
    return answer({ outcome: e instanceof StockScansError && e.problem === "not_ready" ? "not_ready" : "unavailable" }, 503);
  }
}
