import "server-only";
import { cookies } from "next/headers";
import { SESSION_COOKIE, authConfig, readSession, type Session } from "@/lib/auth";
import { memberAllowed } from "./member-gate";

/**
 * Who the request's session belongs to, or null when there is none (or a member's access has ended). Server actions
 * and endpoints check this themselves: an action is reachable by a direct POST, and the proxy's check covers pages,
 * not every way an action can be called.
 */
export async function currentSession(): Promise<Session | null> {
  const cfg = authConfig();
  if (!cfg) return null;
  const jar = await cookies();
  const s = readSession(cfg, jar.get(SESSION_COOKIE)?.value);
  if (!s) return null;
  if (s.kind === "member") {
    try {
      if (!(await memberAllowed(s.memberId, s.issuedAt))) return null;
    } catch (e) {
      console.error("[auth] member check failed:", e instanceof Error ? e.name : "");
      return null;
    }
  }
  return s;
}

/** True for any signed-in reader: the owner or an invited member. */
export async function hasSession(): Promise<boolean> {
  return (await currentSession()) != null;
}

/** True only for the owner: portfolio, watchlists, alerts, settings, people and the StockScans connection. */
export async function isOwner(): Promise<boolean> {
  return (await currentSession())?.kind === "owner";
}
