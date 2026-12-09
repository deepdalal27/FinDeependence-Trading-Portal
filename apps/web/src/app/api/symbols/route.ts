import { NextResponse } from "next/server";
import { getDb } from "@/lib/server/db";
import { getSymbols } from "@/lib/server/queries";

// Built at most hourly and served from the cache in between: the search box costs the database one small read an hour.
// The proxy checks the session before anything is served, cached responses included.
export const dynamic = "force-static";
export const revalidate = 3600;

/** Every scored stock as [symbol, name, sector], for the search box (fetched once, when it is first opened). */
export async function GET() {
  const db = getDb();
  const symbols = db ? await getSymbols(db) : [];
  return NextResponse.json({ symbols });
}
