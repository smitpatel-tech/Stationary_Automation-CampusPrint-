/**
 * db.ts — PostgreSQL connection pools and transaction helpers.
 *
 * Two pools (two Postgres roles):
 *   appPool    — cp_app, RLS ENFORCED. Used by every request handler via
 *                withUser() or withShop(). Never call appPool directly in routes.
 *   workerPool — cp_worker, BYPASSRLS. Used ONLY by: reaper, retention job,
 *                /api/admin routes, and the migration runner.
 *
 * Transaction helpers:
 *   withUser(userId, fn)  — BEGIN; SET LOCAL app.user_id = ?; fn(sql); COMMIT
 *   withShop(shopId, fn)  — BEGIN; SET LOCAL app.shop_id  = ?; fn(sql); COMMIT
 *   withWorker(fn)        — BEGIN; fn(sql); COMMIT  (no context, worker pool)
 *
 * Route handlers MUST use these helpers. They must never import appPool or
 * workerPool directly, and must never set both app.user_id and app.shop_id
 * in the same transaction.
 */

import postgres from 'postgres';
import { config } from './config.js';

// ── Pool creation ─────────────────────────────────────────────────────────────

export const appPool = postgres(config.databaseUrlApp, {
  max:         10,
  idle_timeout: 20,
  connect_timeout: 10,
  transform: postgres.camel,   // DB column names are snake_case; JS gets camelCase
  onnotice:  () => {},         // suppress NOTICE from migrations/functions
});

export const workerPool = postgres(config.databaseUrlWorker, {
  max:         5,
  idle_timeout: 20,
  connect_timeout: 10,
  transform: postgres.camel,
  onnotice:  () => {},
});

// ── Transaction helpers ───────────────────────────────────────────────────────

/**
 * Student context: sets app.user_id (RLS enforced via cp_app).
 * Use for all student-facing request handlers.
 */
export async function withUser<T>(
  userId: string,
  fn: (sql: postgres.TransactionSql) => Promise<T>,
): Promise<T> {
  return appPool.begin(async (sql) => {
    await sql`SELECT set_config('app.user_id', ${userId}, true)`;
    return fn(sql);
  }) as Promise<T>;
}

/**
 * Staff / agent / webhook context: sets app.shop_id (RLS enforced via cp_app).
 * Use for all staff-facing, agent, and webhook request handlers.
 */
export async function withShop<T>(
  shopId: string,
  fn: (sql: postgres.TransactionSql) => Promise<T>,
): Promise<T> {
  return appPool.begin(async (sql) => {
    await sql`SELECT set_config('app.shop_id', ${shopId}, true)`;
    return fn(sql);
  }) as Promise<T>;
}

/**
 * Worker context: no RLS (cp_worker BYPASSRLS).
 * ONLY for: reaper, retention job, migration runner, /api/admin routes.
 */
export async function withWorker<T>(
  fn: (sql: postgres.TransactionSql) => Promise<T>,
): Promise<T> {
  return workerPool.begin(async (sql) => fn(sql)) as Promise<T>;
}
