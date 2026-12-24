import { NextResponse, type NextRequest } from "next/server";
import { decodeBundlePayload, priceHistory } from "@fd/data/bundle";
import { analyzeFundamentals } from "@fd/quant";
import type { StoredFundamentalsAnswer } from "@/lib/company";
import { getDb } from "@/lib/server/db";
import { getFundamentalsPayload } from "@/lib/server/queries";
import { isOwner } from "@/lib/server/session";
import { storedPrices } from "@/lib/server/stockscans";

// The figures are read through the owner's own accounts (StockScans, DalalOS), whose terms do not allow showing them
// to others: the owner only, and never cached.
export const dynamic = "force-dynamic";

const SYMBOL = /^[A-Z0-9][A-Z0-9&_.-]{0,19}$/;
const answer = (body: StoredFundamentalsAnswer, status = 200) => NextResponse.json(body, { status, headers: { "Cache-Control": "private, no-store" } });

/** The portal's analysis of a company's stored results: GET ?symbol=TCS. */
export async function GET(req: NextRequest) {
  if (!(await isOwner())) return answer({ ok: false, message: "Sign in again to see the company's figures." }, 401);
  const symbol = (req.nextUrl.searchParams.get("symbol") ?? "").trim().toUpperCase();
  if (!SYMBOL.test(symbol)) return answer({ ok: false, message: "That is not a stock symbol." }, 400);
  const db = getDb();
  if (!db) return answer({ ok: false, message: "The portal's database is not connected." }, 503);
  try {
    const [stored, prices] = await Promise.all([getFundamentalsPayload(db, symbol), storedPrices(db, symbol)]);
    if (!stored) return answer({ ok: true, found: false });
    const { bundle, monthEnds } = decodeBundlePayload(stored.payload);
    const report = analyzeFundamentals(bundle, {
      price: prices.price, priceHistory: priceHistory(monthEnds, prices.history, prices.actions), corporateActions: prices.actions,
    });
    return answer({ ok: true, found: true, report, price: prices.price, source: stored.source, assembledAt: stored.assembledAt });
  } catch (err) {
    console.warn("[company] fundamentals failed:", (err as Error).message.slice(0, 200));
    return answer({ ok: false, message: "The stored results could not be read just now. Try again in a minute." }, 500);
  }
}
