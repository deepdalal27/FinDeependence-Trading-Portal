import "server-only";
import { cookies } from "next/headers";
import { SESSION_COOKIE, authConfig, verifySessionToken } from "@/lib/auth";

/**
 * True when the request carries a valid session. Server actions check this themselves: an action is reachable by a
 * direct POST, and the proxy's check covers pages, not every way an action can be called.
 */
export async function hasSession(): Promise<boolean> {
  const cfg = authConfig();
  if (!cfg) return false;
  const jar = await cookies();
  return verifySessionToken(cfg, jar.get(SESSION_COOKIE)?.value);
}
