import { timingSafeEqual, createHash } from "node:crypto";
import { revalidatePath } from "next/cache";
import { NextResponse, type NextRequest } from "next/server";

export const dynamic = "force-dynamic";

/**
 * Called by the daily data job after the analytics step, so the pages show the new session at once instead of
 * waiting for their hourly refresh: POST with "Authorization: Bearer <REVALIDATE_SECRET>". Answers 404 when the
 * secret is not configured.
 */
export async function POST(req: NextRequest) {
  const secret = process.env.REVALIDATE_SECRET ?? "";
  if (secret.length < 32) return new NextResponse(null, { status: 404 });
  const given = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
  const digest = (s: string) => createHash("sha256").update(s).digest();
  if (!timingSafeEqual(digest(given), digest(secret))) return new NextResponse(null, { status: 401 });
  revalidatePath("/", "layout");
  return NextResponse.json({ revalidated: true, at: new Date().toISOString() });
}
