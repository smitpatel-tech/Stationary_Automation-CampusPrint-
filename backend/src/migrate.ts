/**
 * migrate.ts — Sequential SQL migration runner.
 *
 * Reads every *.sql file in backend/migration/ in numeric order, tracks which
 * ones have been applied in a schema_migrations table, and runs each pending
 * migration in its own transaction.
 *
 * MUST be called with the workerPool (cp_worker BYPASSRLS) because:
 *   - schema_migrations table may not exist yet on first run.
 *   - Migrations may create tables / roles that RLS would block.
 *
 * Usage: called once in index.ts BEFORE the Fastify server starts listening.
 */

import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import postgres from 'postgres';
import { workerPool } from './db.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MIGRATIONS_DIR = path.resolve(__dirname, '..', 'migration');

export async function runMigrations(sql: postgres.Sql = workerPool): Promise<void> {
  // Ensure tracking table exists (idempotent).
  await sql`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      name       text PRIMARY KEY,
      applied_at timestamptz NOT NULL DEFAULT now()
    )
  `;

  // Read and sort migration files numerically.
  const allFiles = await readdir(MIGRATIONS_DIR);
  const sqlFiles = allFiles
    .filter(f => f.endsWith('.sql'))
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));

  for (const filename of sqlFiles) {
    const already = await sql`
      SELECT 1 FROM schema_migrations WHERE name = ${filename}
    `;
    if (already.length > 0) {
      console.log(`[migrate] ⏭  ${filename} (already applied)`);
      continue;
    }

    if (filename === '001_init.sql') {
      const tablesExist = await sql`
        SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'users'
      `;
      if (tablesExist.length > 0) {
        await sql`INSERT INTO schema_migrations (name) VALUES ('001_init.sql') ON CONFLICT DO NOTHING`;
        console.log(`[migrate] ⏭  001_init.sql (already initialized in database)`);
        continue;
      }
    }

    console.log(`[migrate] ▶  ${filename} …`);
    const sqlText = await readFile(path.join(MIGRATIONS_DIR, filename), 'utf-8');

    // Run using a reserved connection so statements with BEGIN/COMMIT do not error.
    const reserved = await sql.reserve();
    try {
      await reserved.unsafe(sqlText);
    } finally {
      reserved.release();
    }

    await sql`
      INSERT INTO schema_migrations (name) VALUES (${filename})
    `;
    console.log(`[migrate] ✅  ${filename} applied`);
  }
}
