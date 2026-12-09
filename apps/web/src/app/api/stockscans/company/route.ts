import { NextResponse, type NextRequest } from "next/server";
import { authConfig } from "@/lib/auth";
import { getDb } from "@/lib/server/db";
import { sameOrigin } from "@/lib/server/request";
import { hasSession } from "@/lib/server/session";
import { readStockScansCompany } from "@/lib/server/stockscans";
import type { StockScansAnswer } from "@/lib/stockscans";

// Read when the user asks, every time: StockScans' figures are never cached or stored (their terms).
export const dynamic = "force-dynamic";
// Seven or eight StockScans calls, a few at a time.
export const maxDuration = 60;

const SYMBOL = /^[A-Z0-9][A-Z0-9&_.-]{0,19}$/;
const NO_STORE = { "Cache-Control": "private, no-store" };

const answer = (body: StockScansAnswer, status = 200) => NextResponse.json(body, { status, headers: NO_STORE });

/**
 * One company from StockScans, for the panel on its stock page: POST {"symbol": "TCS"}. A POST from this site only,
 * since each read spends the user's StockScans allowance.
 */
export async function POST(req: NextRequest) {
  if (!sameOrigin(req)) return new NextResponse("Cross-site request refused", { status: 403 });
  if (!(await hasSession())) return answer({ ok: false, problem: "signed_out", message: "Sign in again to read StockScans." }, 401);
  let symbol = "";
  try {
    symbol = String(((await req.json()) as { symbol?: unknown }).symbol ?? "").trim().toUpperCase();
  } catch {
    // an unreadable body is treated as no symbol
  }
  if (!SYMBOL.test(symbol)) return answer({ ok: false, problem: "not_found", message: "That is not a stock symbol." }, 400);
  const cfg = authConfig();
  const db = getDb();
  if (!cfg || !db) return answer({ ok: false, problem: "unavailable", message: "The portal's database is not connected." }, 503);
  return answer(await readStockScansCompany({ db, secret: cfg.secret }, symbol));
}
