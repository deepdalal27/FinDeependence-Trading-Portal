import { NextResponse, type NextRequest } from "next/server";
import { ROLE_COOKIE, SESSION_COOKIE, authConfig, createMemberToken, createSessionToken, passwordMatches, safeNextPath } from "@/lib/auth";
import { decoyHash, verifyPassword } from "@/lib/passwords";
import { getDb } from "@/lib/server/db";
import { forgetMember } from "@/lib/server/member-gate";
import { memberForSignIn, recordSignIn } from "@/lib/server/members";
import { sameOrigin } from "@/lib/server/request";
import { setSessionCookies } from "@/lib/server/session-cookies";

export const dynamic = "force-dynamic";

/** Every failed attempt waits this long: a slow guess rate on top of a long password. */
const FAILURE_DELAY_MS = 1_000;

/**
 * Sign in or sign out (intent=logout), from the plain forms on the sign-in page and in the menu.
 *
 * With an email, an invited member signs in with their own password. The owner signs in with the portal password,
 * with the email left empty (or any email: the portal password is the owner's whatever is typed beside it).
 */
export async function POST(req: NextRequest) {
  if (!sameOrigin(req)) return new NextResponse("Cross-site request refused", { status: 403 });
  const form = await req.formData();
  const to = (path: string) => NextResponse.redirect(new URL(path, req.nextUrl), 303);

  if (form.get("intent") === "logout") {
    const res = to("/login?signedOut=1");
    res.cookies.delete(SESSION_COOKIE);
    res.cookies.delete(ROLE_COOKIE);
    return res;
  }

  const next = safeNextPath(String(form.get("next") ?? "/"));
  const cfg = authConfig();
  if (!cfg) return to("/login?error=config");
  const email = String(form.get("email") ?? "").trim().slice(0, 200);
  const password = String(form.get("password") ?? "").slice(0, 500);
  const failed = async (error: string) => {
    await new Promise((r) => setTimeout(r, FAILURE_DELAY_MS));
    console.warn("[auth] failed sign-in attempt");
    const keep = new URLSearchParams({ error });
    if (email) keep.set("email", email);
    if (next !== "/") keep.set("next", next);
    return to(`/login?${keep}`);
  };

  if (email) {
    const db = getDb();
    let member: Awaited<ReturnType<typeof memberForSignIn>> = null;
    try {
      member = db ? await memberForSignIn(db, email) : null;
    } catch (e) {
      // 42P01: the members table is not in the database yet (the next daily load adds it); the owner can still sign in
      const code = (e as { code?: unknown; cause?: { code?: unknown } } | null)?.cause?.code ?? (e as { code?: unknown } | null)?.code;
      if (code !== "42P01") console.error("[auth] member lookup failed:", e instanceof Error ? e.name : "");
    }
    // the same work whether or not the email is known, so the answer's timing does not tell
    const matches = await verifyPassword(password, member?.passwordHash ?? (await decoyHash()));
    if (member && matches) {
      if (member.disabled) return failed("disabled");
      await recordSignIn(db!, member.id).catch(() => undefined);
      forgetMember(member.id);
      const res = to(next);
      setSessionCookies(res, createMemberToken(cfg, member.id), "member");
      return res;
    }
  }

  if (!passwordMatches(cfg, password)) return failed("password");
  const res = to(next);
  setSessionCookies(res, createSessionToken(cfg), "owner");
  return res;
}
