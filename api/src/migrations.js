import { readdir, readFile } from "node:fs/promises";

const dir = new URL("../../db/", import.meta.url);

/**
 * Discover ordered SQL migrations (NNN_name.sql) in /db.
 * Every migration runs once. The legacy baseline marker 001_core is also
 * recognized so restarts never overwrite functions installed by later migrations.
 */
export async function loadMigrations() {
  const names = (await readdir(dir))
    .filter((n) => /^\d{3}_[a-z0-9_]+\.sql$/.test(n))
    .sort();
  return Promise.all(
    names.map(async (name) => ({
      version: name.replace(/\.sql$/, ""),
      baseline: name.startsWith("001_"),
      sql: await readFile(new URL(name, dir), "utf8"),
    })),
  );
}

/** Caller holds the migration advisory lock and transaction. */
export async function applyMigrations(conn, migrations) {
  migrations ??= await loadMigrations();
  await conn.query("CREATE TABLE IF NOT EXISTS schema_migrations(version text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())");
  for (const m of migrations) {
    const { rows } = await conn.query(
      "SELECT version FROM schema_migrations WHERE version=$1 OR ($2::boolean AND version='001_core')",
      [m.version, m.baseline]);
    if (rows.length) continue;
    await conn.query(m.sql);
    await conn.query("INSERT INTO schema_migrations(version) VALUES($1) ON CONFLICT DO NOTHING", [m.version]);
  }
}
