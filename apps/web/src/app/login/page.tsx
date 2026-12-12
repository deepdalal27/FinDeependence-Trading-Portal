import type { Metadata } from "next";
import Link from "next/link";
import { LogoRound } from "@/components/Logo";
import { authConfig, safeNextPath } from "@/lib/auth";

export const metadata: Metadata = { title: "Sign in" };
export const dynamic = "force-dynamic";

const MESSAGES: Record<string, string> = {
  password: "That email and password do not match. Try again.",
  disabled: "Your access to the portal has been turned off. Ask the owner if you think this is a mistake.",
  ended: "You were signed out: your password was changed or your access ended. Sign in again.",
  unavailable: "The portal could not check your account just now. Try again in a minute.",
  config: "Sign-in is not set up on this server: PORTAL_PASSWORD (12 characters or more) and SESSION_SECRET (32 or more) must be set.",
};

export default async function LoginPage({ searchParams }: PageProps<"/login">) {
  const sp = await searchParams;
  const one = (v: string | string[] | undefined) => (typeof v === "string" ? v : undefined);
  const next = safeNextPath(one(sp.next));
  const configured = authConfig() != null;
  const error = !configured ? MESSAGES.config : one(sp.error) ? (MESSAGES[one(sp.error)!] ?? MESSAGES.password) : null;

  return (
    <main className="relative grid min-h-dvh place-items-center overflow-hidden px-5 py-10">
      {/* The logo's rising line, drawn large and faint behind the form. */}
      <svg className="pointer-events-none absolute inset-x-0 bottom-0 h-[62vh] w-full opacity-[0.07]" viewBox="0 0 1000 400" preserveAspectRatio="none" aria-hidden="true">
        <polyline points="0,380 250,250 480,300 720,110 1000,90" fill="none" stroke="var(--color-teal)" strokeWidth="3" vectorEffect="non-scaling-stroke" />
      </svg>
      <div className="relative w-full max-w-[380px]">
        <div className="mb-9 flex justify-center">
          <LogoRound size={176} priority />
        </div>
        <form method="post" action="/api/session" className="panel space-y-4 p-5 sm:p-6">
          <input type="hidden" name="next" value={next} />
          <div>
            <h1 className="text-[20px] leading-7 text-ink">Sign in</h1>
            <p className="text-sm text-ink-3">Indian equity research, by invitation.</p>
          </div>
          <label className="block">
            <span className="mb-1.5 block text-sm text-ink-2">Email</span>
            <input
              type="email"
              name="email"
              maxLength={200}
              autoComplete="username"
              defaultValue={one(sp.email) ?? ""}
              autoFocus={!one(sp.email)}
              disabled={!configured}
              className="field disabled:opacity-50"
            />
            <span className="mt-1.5 block text-2xs text-ink-3">The email your invite was sent to. The owner can leave it empty.</span>
          </label>
          <label className="block">
            <span className="mb-1.5 block text-sm text-ink-2">Password</span>
            <input type="password" name="password" required autoComplete="current-password" autoFocus={!!one(sp.email)} disabled={!configured} className="field disabled:opacity-50" />
          </label>
          {error ? (
            <p role="alert" className="text-sm text-down">
              {error}
            </p>
          ) : one(sp.signedOut) ? (
            <p className="text-sm text-ink-3">You are signed out.</p>
          ) : null}
          <button type="submit" disabled={!configured} className="btn btn-primary w-full">
            Sign in
          </button>
        </form>
        <p className="mt-5 text-center text-sm text-ink-3">
          No account?{" "}
          <Link href="/plans" className="link">
            See how access works
          </Link>
        </p>
        <p className="mt-4 text-center text-xs leading-5 text-ink-3">
          Private research and paper trading only. Nothing here is investment advice, and no orders are placed.{" "}
          <Link href="/welcome" className="link">
            About FinDeependence
          </Link>
        </p>
      </div>
    </main>
  );
}
