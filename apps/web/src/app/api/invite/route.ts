import { NextResponse, type NextRequest } from "next/server";
import { authConfig, createMemberToken } from "@/lib/auth";
import { hashPassword, passwordProblem } from "@/lib/passwords";
import { getDb } from "@/lib/server/db";
import { acceptInvite } from "@/lib/server/members";
import { sameOrigin } from "@/lib/server/request";
import { setSessionCookies } from "@/lib/server/session-cookies";

export const dynamic = "force-dynamic";

/** Accepts an invite from /invite/<token>: makes the account with the name and password chosen, then signs in. */
export async function POST(req: NextRequest) {
  if (!sameOrigin(req)) return new NextResponse("Cross-site request refused", { status: 403 });
  const form = await req.formData();
  const token = String(form.get("token") ?? "").slice(0, 100);
  const back = (error: string) => NextResponse.redirect(new URL(`/invite/${encodeURIComponent(token)}?error=${error}`, req.nextUrl), 303);
  const cfg = authConfig();
  const db = getDb();
  if (!cfg || !db) return back("unavailable");

  const password = String(form.get("password") ?? "").slice(0, 500);
  const problem = passwordProblem(password, String(form.get("confirm") ?? "").slice(0, 500));
  if (problem) return back(problem);

  let result: Awaited<ReturnType<typeof acceptInvite>>;
  try {
    result = await acceptInvite(db, token, String(form.get("name") ?? ""), await hashPassword(password));
  } catch (e) {
    console.error("[invite] could not accept:", e instanceof Error ? e.name : "");
    return back("unavailable");
  }
  if (!result.ok) return back(result.problem);
  const res = NextResponse.redirect(new URL("/", req.nextUrl), 303);
  setSessionCookies(res, createMemberToken(cfg, result.memberId), "member");
  return res;
}
