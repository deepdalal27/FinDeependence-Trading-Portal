/** Whole-page states for a build without a database, or a database that has no analysed session yet. */
export function NoDatabase() {
  return (
    <div className="panel mx-auto max-w-xl p-6">
      <h1 className="text-xl text-ink">Database not connected</h1>
      <p className="mt-2 text-sm text-ink-2">
        This build has no DATABASE_URL, so there is nothing to show. Set it to a read-only connection to the portal&apos;s database
        and rebuild. For local work, seed a development database with apps/ingest/scripts/seed-dev.ts.
      </p>
    </div>
  );
}

export function NoSession() {
  return (
    <div className="panel mx-auto max-w-xl p-6">
      <h1 className="text-xl text-ink">No analysed session yet</h1>
      <p className="mt-2 text-sm text-ink-2">
        The database is connected but the analytics job has not run. Run the daily data load, which ends with the analytics step, then
        reload this page.
      </p>
    </div>
  );
}

/** The tables for the user's own data are added by a migration that the daily data load applies; a deploy can come first. */
export function UserTablesMissing({ page }: { page: string }) {
  return (
    <div className="panel mx-auto max-w-xl p-6">
      <h1 className="text-xl text-ink">Not ready yet</h1>
      <p className="mt-2 text-sm text-ink-2">
        The database has no tables for your {page} yet. The daily data load adds them the next time it runs (weekdays after 20:47 IST),
        or when it is started by hand from GitHub Actions. Then reload this page.
      </p>
    </div>
  );
}
