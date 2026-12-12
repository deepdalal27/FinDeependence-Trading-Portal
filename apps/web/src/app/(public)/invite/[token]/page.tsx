import type { Metadata } from "next";
import Link from "next/link";
import { PublicShell } from "@/components/PublicShell";
import { MEMBER_PASSWORD_MIN, PASSWORD_MESSAGES, type PasswordProblem } from "@/lib/passwords";
import { formatIstTime } from "@/lib/format";
import { getDb } from "@/lib/server/db";
import { ACCEPT_MESSAGES, findInvite, type AcceptProblem, type InviteState } from "@/lib/server/members";

// The site-wide Referrer-Policy (same-origin) keeps the link from other sites. "no-referrer" here would make the
// browser send "Origin: null" with the form, which the endpoint refuses as cross-site.
export const metadata: Metadata = { title: "Your invite" };
export const dynamic = "force-dynamic";

const ERRORS: Record<string, string> = { ...PASSWORD_MESSAGES, ...ACCEPT_MESSAGES, unavailable: "The portal could not save this just now. Try again in a minute." } satisfies Record<
  PasswordProblem | AcceptProblem | "unavailable",
  string
>;

const CLOSED: Record<Exclude<InviteState["state"], "open">, { title: string; text: string }> = {
  used: { title: "This invite has been used", text: "Its account is ready. Sign in with the email it was sent to and the password chosen then." },
  expired: { title: "This invite has expired", text: "Invite links work for seven days. Ask the person who invited you for a new one." },
  cancelled: { title: "This invite was cancelled", text: "Ask the person who invited you for a new one." },
  unknown: { title: "This invite link is not valid", text: "Check that the whole link was copied, or ask the person who invited you for a new one." },
};

async function lookup(token: string): Promise<InviteState | null> {
  const db = getDb();
  if (!db) return null;
  try {
    return await findInvite(db, token);
  } catch (e) {
    console.error("[invite] lookup failed:", e instanceof Error ? e.name : "");
    return null;
  }
}

export default async function InvitePage({ params, searchParams }: PageProps<"/invite/[token]">) {
  const { token } = await params;
  const sp = await searchParams;
  const error = typeof sp.error === "string" ? (ERRORS[sp.error] ?? null) : null;
  const invite = await lookup(token);

  return (
    <PublicShell>
      <div className="mx-auto grid max-w-md px-5 pt-14 sm:pt-20">
        {!invite ? (
          <div className="panel p-6">
            <h1 className="text-[22px] leading-8 text-ink">The portal cannot read invites just now</h1>
            <p className="mt-2 text-sm leading-6 text-ink-2">Try the link again in a few minutes.</p>
          </div>
        ) : invite.state !== "open" ? (
          <div className="panel p-6">
            <h1 className="text-[22px] leading-8 text-ink">{CLOSED[invite.state].title}</h1>
            <p className="mt-2 text-sm leading-6 text-ink-2">{CLOSED[invite.state].text}</p>
            <Link href="/login" className="btn btn-primary mt-5">
              Go to sign in
            </Link>
          </div>
        ) : (
          <form method="post" action="/api/invite" className="panel space-y-4 p-5 sm:p-6">
            <input type="hidden" name="token" value={token} />
            <div>
              <h1 className="text-[22px] leading-8 text-ink">You are invited to FinDeependence</h1>
              <p className="mt-1 text-sm leading-6 text-ink-2">
                Choose a password to finish. Afterwards you sign in with <span className="text-ink">{invite.email}</span> and this password.
              </p>
            </div>
            <label className="block">
              <span className="mb-1.5 block text-sm text-ink-2">Your name</span>
              <input name="name" required maxLength={80} defaultValue={invite.name} autoComplete="name" className="field" />
            </label>
            {/* For password managers: the account's user name. */}
            <input type="email" name="username" value={invite.email} autoComplete="username" readOnly hidden />
            <label className="block">
              <span className="mb-1.5 block text-sm text-ink-2">Password</span>
              <input type="password" name="password" required minLength={MEMBER_PASSWORD_MIN} maxLength={200} autoComplete="new-password" className="field" />
              <span className="mt-1.5 block text-2xs text-ink-3">At least {MEMBER_PASSWORD_MIN} characters. A short sentence is easy to remember and hard to guess.</span>
            </label>
            <label className="block">
              <span className="mb-1.5 block text-sm text-ink-2">Password again</span>
              <input type="password" name="confirm" required minLength={MEMBER_PASSWORD_MIN} maxLength={200} autoComplete="new-password" className="field" />
            </label>
            {error ? (
              <p role="alert" className="text-sm text-down">
                {error}
              </p>
            ) : null}
            <button type="submit" className="btn btn-primary w-full">
              Create my account
            </button>
            <p className="text-2xs leading-5 text-ink-3">
              This link works once, until {formatIstTime(invite.expiresAt, true)}. By joining you accept that the portal is research for learning, not investment
              advice, and places no orders.
            </p>
          </form>
        )}
      </div>
    </PublicShell>
  );
}
