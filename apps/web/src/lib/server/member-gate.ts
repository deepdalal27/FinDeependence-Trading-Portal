import { TtlCache } from "@/lib/ttl-cache";
import { getDb } from "./db";
import { memberSessionState, sessionAccepted, type SessionState } from "./members";

/**
 * Whether a member's signed session may still be used: checked on every request (by the proxy and by actions), so a
 * member whose access is turned off, or who changed the password elsewhere, is signed out within a minute. Each
 * server instance asks the database at most once a minute per member. Without a database nobody passes; a database
 * error is thrown to the caller, which refuses the request.
 */
const states = new TtlCache<SessionState | null>({ ttlMs: 60_000, failTtlMs: 60_000, maxEntries: 500 });

export async function memberAllowed(memberId: number, issuedAt: number): Promise<boolean> {
  const db = getDb();
  if (!db) return false;
  const state = await states.get(String(memberId), () => memberSessionState(db, memberId));
  return sessionAccepted(state, issuedAt);
}

/** Forget what this instance knows about a member, after a change to the member's access or password. */
export function forgetMember(memberId: number) {
  states.delete(String(memberId));
}
