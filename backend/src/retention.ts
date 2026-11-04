/**
 * retention.ts — File Retention Job
 *
 * Runs every RETENTION_INTERVAL_MS (default 10 min) in the worker pool
 * (BYPASSRLS) so it can sweep ALL shops in one pass.
 *
 * What it does:
 *   1. Finds order_files that belong to orders in a terminal status
 *      (READY, COLLECTED, CANCELLED, FAILED, EXPIRED) AND where the order's
 *      updated_at is older than RETENTION_TTL_MS (default 24 h) AND the file
 *      has not yet been purged (purged_at IS NULL).
 *   2. Deletes both the original upload (storage_key) and the print-ready PDF
 *      (pdf_key) from the Storage implementation.
 *   3. Marks the file as purged: sets purged_at = NOW(), nulls storage_key and
 *      pdf_key so subsequent sweeps skip it.
 *
 * Invariants:
 *   - Uses workerPool / withWorker only — never appPool.
 *   - Idempotent: files with purged_at IS NOT NULL are skipped.
 *   - Does NOT delete order_events — audit trail is permanent.
 *   - storage.delete() is a no-op if the key no longer exists on disk
 *     (ENOENT is swallowed by LocalDiskStorage.delete()).
 */

import { workerPool } from './db.js';
import { storage }    from './storage.js';

const RETENTION_INTERVAL_MS = Number(process.env.RETENTION_INTERVAL_MS ?? 10 * 60 * 1000); // 10 min
export const RETENTION_TTL_MS      = Number(process.env.RETENTION_TTL_MS      ?? 24 * 60 * 60 * 1000); // 24 h

const TERMINAL_STATUSES = ['READY', 'COLLECTED', 'CANCELLED', 'FAILED', 'EXPIRED'];

let retentionTimer: ReturnType<typeof setTimeout> | null = null;

export function startRetention(): void {
  if (retentionTimer) return; // already running
  console.log(`[retention] Starting file retention job (interval ${RETENTION_INTERVAL_MS / 1000}s, TTL ${RETENTION_TTL_MS / 3600_000}h)`);
  scheduleNext();
}

export function stopRetention(): void {
  if (retentionTimer) {
    clearTimeout(retentionTimer);
    retentionTimer = null;
  }
}

function scheduleNext(): void {
  retentionTimer = setTimeout(async () => {
    try { await runRetention(); } catch (err) {
      console.error('[retention] Error:', err);
    }
    scheduleNext(); // always reschedule
  }, RETENTION_INTERVAL_MS);
}

// Exported for direct call in smoke tests
export async function runRetention(): Promise<{ purged: number }> {
  const cutoff = new Date(Date.now() - RETENTION_TTL_MS);

  // Find all un-purged files from terminal orders older than cutoff
  const files = await workerPool<{
    id: string;
    storageKey: string | null;
    pdfKey:     string | null;
  }[]>`
    SELECT f.id, f.storage_key, f.pdf_key
    FROM   order_files f
    JOIN   orders      o ON o.id = f.order_id
    WHERE  o.status   = ANY(${TERMINAL_STATUSES}::text[])
      AND  COALESCE(o.finalized_at, o.updated_at) < ${cutoff}
      AND  f.purged_at IS NULL
    LIMIT  200
  `;

  if (files.length === 0) return { purged: 0 };

  let purgedCount = 0;
  for (const file of files) {
    try {
      // Delete storage objects (no-op if already missing)
      if (file.storageKey) await storage.delete(file.storageKey);
      if (file.pdfKey)     await storage.delete(file.pdfKey);

      // Mark as purged — null out keys so subsequent sweeps skip cleanly
      await workerPool`
        UPDATE order_files
        SET    purged_at   = now(),
               storage_key = NULL,
               pdf_key     = NULL
        WHERE  id = ${file.id}::uuid
          AND  purged_at IS NULL
      `;

      purgedCount++;
    } catch (err) {
      console.error(`[retention] Failed to purge file ${file.id}:`, err);
    }
  }

  if (purgedCount > 0) {
    console.log(`[retention] Purged ${purgedCount} file(s) (cutoff: ${cutoff.toISOString()})`);
  }

  return { purged: purgedCount };
}
