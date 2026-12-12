import type { NextResponse } from "next/server";
import { ROLE_COOKIE, SESSION_COOKIE, SESSION_DAYS } from "@/lib/auth";

/**
 * Sets the signed session cookie (httpOnly) and the role cookie the page's head script reads to hide the owner's
 * menus from a member before the first paint (it decides nothing: every check reads the signed session).
 */
export function setSessionCookies(res: NextResponse, token: string, role: "owner" | "member") {
  const base = { secure: process.env.NODE_ENV === "production", sameSite: "lax" as const, path: "/", maxAge: SESSION_DAYS * 86_400 };
  res.cookies.set(SESSION_COOKIE, token, { ...base, httpOnly: true });
  if (role === "member") res.cookies.set(ROLE_COOKIE, "member", base);
  else res.cookies.delete(ROLE_COOKIE);
}
