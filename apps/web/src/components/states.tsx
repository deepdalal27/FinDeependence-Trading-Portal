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
