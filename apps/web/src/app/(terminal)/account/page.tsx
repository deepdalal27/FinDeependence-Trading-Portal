import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { PageHeader, Panel } from "@/components/Panel";
import { ThemeChoices } from "@/components/ThemeMenu";
import { formatIstTime } from "@/lib/format";
import { MEMBER_PASSWORD_MIN, PASSWORD_MESSAGES } from "@/lib/passwords";
import { getDb } from "@/lib/server/db";
import { getMember } from "@/lib/server/members";
import { currentSession } from "@/lib/server/session";

export const metadata: Metadata = { title: "Your account" };
export const dynamic = "force-dynamic";

const ERRORS: Record<string, string> = {
  ...PASSWORD_MESSAGES,
  current: "Your current password is not right.",
  unavailable: "The portal could not save this just now. Try again in a minute.",
};

/** An invited member's own page: who they are, the theme and their password. (The owner is sent to Settings.) */
export default async function AccountPage({ searchParams }: PageProps<"/account">) {
  const session = await currentSession();
  if (session?.kind !== "member") redirect(session ? "/settings" : "/login?next=%2Faccount");
  const db = getDb();
  const member = db ? await getMember(db, session.memberId) : null;
  if (!member) redirect("/login?error=ended");
  const sp = await searchParams;
  const error = typeof sp.error === "string" ? (ERRORS[sp.error] ?? null) : null;

  return (
    <div className="max-w-3xl space-y-4 lg:space-y-5">
      <PageHeader title="Your account" lede={`Signed in as ${member.name}. You can read every research page; the portfolio and alert tools are the owner's.`} />
      <Panel title="Details" source={`Joined ${formatIstTime(member.createdAt, true)}. To change your name or email, ask the owner.`}>
        <dl className="grid gap-x-8 gap-y-3 px-4 pb-5 text-sm sm:grid-cols-2 sm:px-5">
          <div>
            <dt className="text-xs text-ink-3">Name</dt>
            <dd className="text-ink">{member.name}</dd>
          </div>
          <div>
            <dt className="text-xs text-ink-3">Email</dt>
            <dd className="text-ink">{member.email}</dd>
          </div>
        </dl>
      </Panel>
      <Panel title="Appearance" lede="Choose the theme that is easiest on your eyes." source="Saved in this browser only.">
        <div className="px-4 pb-5 sm:px-5">
          <ThemeChoices />
        </div>
      </Panel>
      <Panel id="password" title="Password" lede="Changing it signs you out on every other device.">
        <form method="post" action="/api/account" className="space-y-4 px-4 pb-5 sm:px-5">
          <input type="email" name="username" value={member.email} autoComplete="username" readOnly hidden />
          <div className="grid gap-x-6 gap-y-4 sm:grid-cols-3">
            <label className="block">
              <span className="mb-1.5 block text-xs font-medium text-ink-2">Current password</span>
              <input type="password" name="current" required autoComplete="current-password" className="field" />
            </label>
            <label className="block">
              <span className="mb-1.5 block text-xs font-medium text-ink-2">New password</span>
              <input type="password" name="password" required minLength={MEMBER_PASSWORD_MIN} maxLength={200} autoComplete="new-password" className="field" />
            </label>
            <label className="block">
              <span className="mb-1.5 block text-xs font-medium text-ink-2">New password again</span>
              <input type="password" name="confirm" required minLength={MEMBER_PASSWORD_MIN} maxLength={200} autoComplete="new-password" className="field" />
            </label>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <button type="submit" className="btn btn-primary">
              Change password
            </button>
            {error ? (
              <p role="alert" className="text-sm font-medium text-down">
                {error}
              </p>
            ) : sp.saved ? (
              <p role="status" className="text-sm font-medium text-up">
                ✓ Password changed. Other devices are signed out.
              </p>
            ) : null}
          </div>
        </form>
      </Panel>
    </div>
  );
}
