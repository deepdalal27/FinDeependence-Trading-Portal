import type { Metadata } from "next";
import { LogoMark } from "@/components/Logo";
import { authConfig, safeNextPath } from "@/lib/auth";

export const metadata: Metadata = { title: "Sign in" };
export const dynamic = "force-dynamic";

const MESSAGES: Record<string, string> = {
  password: "That password is not right. Try again.",
  config: "Sign-in is not set up on this server: PORTAL_PASSWORD (12 characters or more) and SESSION_SECRET (32 or more) must be set.",
};

export default async function LoginPage({ searchParams }: PageProps<"/login">) {
  const sp = await searchParams;
  const one = (v: string | string[] | undefined) => (typeof v === "string" ? v : undefined);
  const next = safeNextPath(one(sp.next));
  const configured = authConfig() != null;
  const error = !configured ? MESSAGES.config : one(sp.error) ? (MESSAGES[one(sp.error)!] ?? MESSAGES.password) : null;

  return (
    <main className="grid min-h-dvh place-items-center px-4">
      <div className="w-full max-w-sm">
        <div className="mb-8 flex items-center gap-3">
          <LogoMark size={32} />
          <div>
            <h1 className="text-2xl leading-7 text-ink">FinDeependence</h1>
            <p className="text-sm text-ink-3">Indian equity research terminal</p>
          </div>
        </div>
        <form method="post" action="/api/session" className="panel space-y-4 p-5">
          <input type="hidden" name="next" value={next} />
          <label className="block">
            <span className="mb-1.5 block text-sm text-ink-2">Password</span>
            <input
              type="password"
              name="password"
              required
              autoComplete="current-password"
              autoFocus
              disabled={!configured}
              className="w-full rounded border border-line-strong bg-bg px-3 py-2.5 text-ink outline-none focus:border-gold disabled:opacity-50"
            />
          </label>
          {error ? (
            <p role="alert" className="text-sm text-down">
              {error}
            </p>
          ) : one(sp.signedOut) ? (
            <p className="text-sm text-ink-3">You are signed out.</p>
          ) : null}
          <button
            type="submit"
            disabled={!configured}
            className="w-full rounded bg-gold px-3 py-2.5 font-medium text-bg hover:bg-gold/90 disabled:opacity-50"
          >
            Sign in
          </button>
        </form>
        <p className="mt-6 text-xs leading-5 text-ink-3">
          Private research and paper trading only. Nothing here is investment advice, and no orders are placed.
        </p>
      </div>
    </main>
  );
}
