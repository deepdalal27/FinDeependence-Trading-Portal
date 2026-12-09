import { NextResponse, type NextRequest } from "next/server";
import { authConfig } from "@/lib/auth";
import { getDb } from "@/lib/server/db";
import { sameOrigin } from "@/lib/server/request";
import { hasSession } from "@/lib/server/session";
import { disconnect } from "@/lib/server/stockscans";

export const dynamic = "force-dynamic";

/** "Disconnect" in Settings: asks StockScans to withdraw the portal's access and forgets the tokens. */
export async function POST(req: NextRequest) {
  if (!sameOrigin(req)) return new NextResponse("Cross-site request refused", { status: 403 });
  if (!(await hasSession())) return NextResponse.redirect(new URL("/login?next=%2Fsettings", req.nextUrl), 303);
  const cfg = authConfig();
  const db = getDb();
  const back = (outcome: string) => NextResponse.redirect(new URL(`/settings?stockscans=${outcome}#stockscans`, req.nextUrl), 303);
  if (!cfg || !db) return back("unavailable");
  try {
    await disconnect({ db, secret: cfg.secret });
    return back("disconnected");
  } catch (e) {
    console.error("[stockscans] disconnect failed:", (e as Error).message.slice(0, 200));
    return back("failed");
  }
}
