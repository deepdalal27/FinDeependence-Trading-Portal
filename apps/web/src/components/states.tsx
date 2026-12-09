import type { ReactNode } from "react";

/** A whole-page message in place of a page that cannot show its data yet: what is missing, and what fills it. */
function StateCard({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="panel mx-auto mt-6 max-w-xl p-6 sm:p-8">
      <span className="grid h-10 w-10 place-items-center rounded-full border border-line-strong bg-raised text-ink-2" aria-hidden="true">
        <svg width="18" height="18" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round">
          <circle cx="10" cy="10" r="7.2" />
          <path d="M10 6.2v4.6M10 13.6v.2" />
        </svg>
      </span>
      <h1 className="mt-4 text-[22px] leading-7 text-ink">{title}</h1>
      <p className="mt-2 text-[15px] leading-6 text-ink-2">{children}</p>
    </div>
  );
}

/** Whole-page states for a build without a database, or a database that has no analysed session yet. */
export function NoDatabase() {
  return (
    <StateCard title="Database not connected">
      This build has no DATABASE_URL, so there is nothing to show. Set it to a read-only connection to the portal&apos;s database and
      rebuild. For local work, seed a development database with apps/ingest/scripts/seed-dev.ts.
    </StateCard>
  );
}

export function NoSession() {
  return (
    <StateCard title="No analysed session yet">
      The database is connected but the analytics job has not run. Run the daily data load, which ends with the analytics step, then reload
      this page.
    </StateCard>
  );
}

/** The tables for the user's own data are added by a migration that the daily data load applies; a deploy can come first. */
export function UserTablesMissing({ page }: { page: string }) {
  return (
    <StateCard title="Not ready yet">
      The database has no tables for your {page} yet. The daily data load adds them the next time it runs (weekdays after 20:47 IST), or
      when it is started by hand from GitHub Actions. Then reload this page.
    </StateCard>
  );
}
