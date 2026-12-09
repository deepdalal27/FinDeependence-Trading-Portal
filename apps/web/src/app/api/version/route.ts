import { NextResponse } from "next/server";
import { BUILD_ID } from "@/lib/update";

// A file made once at build time and served from Vercel's cache: no database read, and the proxy lets it through
// without a session check, so open pages can ask often for next to nothing. It only names the commit, which the
// repository's history shows anyway.
export const dynamic = "force-static";

/** The build that is live, for pages opened before it (components/UpdateNotice.tsx). */
export function GET() {
  return NextResponse.json({ build: BUILD_ID });
}
