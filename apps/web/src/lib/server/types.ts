import type { PgDatabase, PgQueryResultHKT } from "drizzle-orm/pg-core";
import type * as schema from "@fd/db/schema";

/** Same handle type as @fd/db's, built from the schema alone so the app never loads the migration runner. */
export type Db = PgDatabase<PgQueryResultHKT, typeof schema>;
