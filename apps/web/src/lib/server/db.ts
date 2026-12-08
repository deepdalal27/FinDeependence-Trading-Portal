import "server-only";
import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import * as schema from "@fd/db/schema";
import type { Db } from "./types";

let handle: Db | null | undefined;

/**
 * The read-only database handle, or null when DATABASE_URL is not set (a build without a database: pages then show
 * that the database is not connected). A small pool: each server instance renders a page with a few queries.
 * Production should use a role that can only SELECT.
 */
export function getDb(): Db | null {
  if (handle !== undefined) return handle;
  const url = process.env.DATABASE_URL;
  if (!url) return (handle = null);
  const pool = new pg.Pool({ connectionString: url, max: 3, idleTimeoutMillis: 10_000, connectionTimeoutMillis: 15_000, application_name: "fd-web" });
  pool.on("error", (err) => console.error("[db] idle client error:", err.message));
  return (handle = drizzle(pool, { schema }) as unknown as Db);
}
