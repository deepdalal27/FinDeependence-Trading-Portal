import { NextResponse, type NextRequest } from "next/server";
import { parseLiveQuery } from "@/lib/live";
import { getLiveSnapshot } from "@/lib/server/live";
import { hasSession } from "@/lib/server/session";

// Read at every request (the feed changes every minute); lib/server/live keeps each value about a minute.
export const dynamic = "force-dynamic";

/**
 * Delayed live prices for the stocks and indices a page shows: `?symbols=A,B&indices=Nifty 50`. The proxy checks
 * the session first; the handler checks it again, as the server actions do.
 */
export async function GET(req: NextRequest) {
  if (!(await hasSession())) return NextResponse.json({ error: "Sign in again to see live prices." }, { status: 401 });
  const query = parseLiveQuery(req.nextUrl.searchParams);
  if ("error" in query) return NextResponse.json({ error: query.error }, { status: 400 });
  const snapshot = await getLiveSnapshot(query);
  return NextResponse.json(snapshot, { headers: { "Cache-Control": "private, no-store" } });
}
