import { NextResponse, type NextRequest } from "next/server";
import { authConfig, createMemberToken } from "@/lib/auth";
import { hashPassword, passwordProblem, verifyPassword } from "@/lib/passwords";
import { getDb } from "@/lib/server/db";
import { forgetMember } from "@/lib/server/member-gate";
import { changePassword, getMember } from "@/lib/server/members";
import { sameOrigin } from "@/lib/server/request";
import { currentSession } from "@/lib/server/session";
import { setSessionCookies } from "@/lib/server/session-cookies";

export const dynamic = "force-dynamic";

/**
 * A member changes their password from /account. Every other session of theirs stops working; this one carries on
 * with a new cookie.
 */
export async function POST(req: NextRequest) {
  if (!sameOrigin(req)) return new NextResponse("Cross-site request refused", { status: 403 });
  const to = (q: string) => NextResponse.redirect(new URL(`/account?${q}`, req.nextUrl), 303);
  const session = await currentSession();
  if (session?.kind !== "member") return NextResponse.redirect(new URL("/login?next=%2Faccount", req.nextUrl), 303);
  const cfg = authConfig();
  const db = getDb();
  if (!cfg || !db) return to("error=unavailable");

  const form = await req.formData();
  const current = String(form.get("current") ?? "").slice(0, 500);
  const password = String(form.get("password") ?? "").slice(0, 500);
  const problem = passwordProblem(password, String(form.get("confirm") ?? "").slice(0, 500));
  if (problem) return to(`error=${problem}`);
  try {
    const member = await getMember(db, session.memberId);
    if (!member) return to("error=unavailable");
    if (!(await verifyPassword(current, member.passwordHash))) {
      await new Promise((r) => setTimeout(r, 1_000));
      return to("error=current");
    }
    const at = await changePassword(db, member.id, await hashPassword(password));
    forgetMember(member.id);
    const res = to("saved=1");
    setSessionCookies(res, createMemberToken(cfg, member.id, at * 1000), "member");
    return res;
  } catch (e) {
    console.error("[account] password change failed:", e instanceof Error ? e.name : "");
    return to("error=unavailable");
  }
}
