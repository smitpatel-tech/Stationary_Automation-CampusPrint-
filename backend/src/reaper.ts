/**
 * reaper.ts — Lease Reaper + Order Expiry Sweep
 *
 * Runs in the worker pool (BYPASSRLS) every 10 seconds:
 *   1. Calls reap_expired_leases() — PL/pgSQL that resets expired PRINTING orders
 *      back to QUEUED (attempts < 2) or NEEDS_REVIEW (attempts >= 2).
 *   2. For each order that was reaped back to QUEUED, re-runs enqueueOrder so it
 *      gets assigned to an available printer.
 *   3. Also re-enqueues any QUEUED orders whose assigned printer has gone offline
 *      (heartbeat > 30 s) so they don't wait forever for a dead printer.
 *   4. (Every EXPIRY_INTERVAL_TICKS ticks) Expires stale DRAFT and
 *      AWAITING_PAYMENT orders that the student abandoned.
 *
 * Uses workerPool (BYPASSRLS) so it can see all shops.
 * For enqueueOrder calls we switch to withShop (appPool, RLS) per order
 * so the queue engine always runs under the correct shop context.
 */

import { workerPool, withShop } from './db.js';
import { enqueueOrder }         from './queue.js';

const REAPER_INTERVAL_MS   = 10_000;  // 10 s
const HEARTBEAT_TTL_MS     = 30_000;  // 30 s — same constant as queue.ts

// Expiry sweep runs every N reaper ticks (every 5 min = 30 ticks × 10 s)
const EXPIRY_INTERVAL_TICKS   = 30;
const DRAFT_TTL_MS            = 24 * 60 * 60 * 1000;  // 24 h
const AWAITING_PAYMENT_TTL_MS =      30 * 60 * 1000;  // 30 min

let reaperTimer: ReturnType<typeof setTimeout> | null = null;
let reaperTick = 0;

export function startReaper(): void {
  if (reaperTimer) return; // already running
  console.log('[reaper] Starting lease reaper (10 s interval)');
  scheduleNext();
}

export function stopReaper(): void {
  if (reaperTimer) {
    clearTimeout(reaperTimer);
    reaperTimer = null;
  }
}

function scheduleNext(): void {
  reaperTimer = setTimeout(async () => {
    try { await runReaper(); } catch (err) {
      console.error('[reaper] Error:', err);
    }
    reaperTick++;
    if (reaperTick % EXPIRY_INTERVAL_TICKS === 0) {
      try { await runExpirySwoop(); } catch (err) {
        console.error('[reaper] Expiry sweep error:', err);
      }
    }
    scheduleNext(); // always reschedule
  }, REAPER_INTERVAL_MS);
}

export async function runReaper(): Promise<void> {
  // Step 1: reap expired leases → QUEUED or NEEDS_REVIEW
  // reap_expired_leases() is BYPASSRLS; run via workerPool directly.
  const [{ reaped }] = await workerPool<[{ reaped: number }]>`
    SELECT reap_expired_leases() AS reaped
  `;

  if (reaped > 0) {
    console.log(`[reaper] Reaped ${reaped} expired lease(s)`);
  }

  // Step 2: find all QUEUED orders with no assigned printer (reaped or newly unassigned)
  const orphaned = await workerPool<{ id: string; shopId: string }[]>`
    SELECT id, shop_id FROM orders
    WHERE status = 'QUEUED' AND assigned_printer_id IS NULL
  `;

  // Step 3: find QUEUED orders whose assigned printer has gone offline
  const cutoff = new Date(Date.now() - HEARTBEAT_TTL_MS);
  const stale = await workerPool<{ id: string; shopId: string }[]>`
    SELECT o.id, o.shop_id
    FROM   orders o
    JOIN   printers p ON p.id = o.assigned_printer_id
    WHERE  o.status = 'QUEUED'
      AND  p.last_heartbeat < ${cutoff}
  `;

  const toReenqueue = [...orphaned, ...stale];
  if (toReenqueue.length === 0) return;

  // Re-enqueue each order in its own shop context (appPool + RLS)
  for (const order of toReenqueue) {
    try {
      await withShop(order.shopId, async (sql) => {
        await enqueueOrder(sql, order.id, {
          actorType:           'system',
          allowedFromStatuses: ['QUEUED'],
        });
      });
    } catch (err) {
      console.error(`[reaper] Failed to re-enqueue order ${order.id}:`, err);
    }
  }

  if (toReenqueue.length > 0) {
    console.log(`[reaper] Re-enqueued ${toReenqueue.length} orphaned/stale order(s)`);
  }
}

// ─── Order Expiry Sweep ───────────────────────────────────────────────────────
// Exported so smoke tests can trigger it directly without waiting for ticks.
export async function runExpirySwoop(): Promise<{ expired: number }> {
  const draftCutoff            = new Date(Date.now() - DRAFT_TTL_MS);
  const awaitingPaymentCutoff  = new Date(Date.now() - AWAITING_PAYMENT_TTL_MS);

  // Expire abandoned DRAFT orders (> 24 h old)
  const draftResult = await workerPool<{ id: string; shopId: string }[]>`
    UPDATE orders
    SET    status     = 'EXPIRED',
           updated_at = now()
    WHERE  status     = 'DRAFT'
      AND  created_at < ${draftCutoff}
    RETURNING id, shop_id
  `;

  // Expire stale AWAITING_PAYMENT orders (Razorpay link timed out, > 30 min)
  const awaitingResult = await workerPool<{ id: string; shopId: string }[]>`
    UPDATE orders
    SET    status     = 'EXPIRED',
           updated_at = now()
    WHERE  status     = 'AWAITING_PAYMENT'
      AND  updated_at < ${awaitingPaymentCutoff}
    RETURNING id, shop_id
  `;

  const allExpired = [...draftResult, ...awaitingResult];

  // Write order_events for audit trail
  for (const item of allExpired) {
    try {
      await workerPool`
        INSERT INTO order_events (shop_id, order_id, event, actor_type, detail)
        VALUES (${item.shopId}::uuid, ${item.id}::uuid, 'status:EXPIRED', 'system', '{}')
      `;
    } catch (err) {
      console.error(`[reaper] Failed to write expiry event for order ${item.id}:`, err);
    }
  }

  if (allExpired.length > 0) {
    console.log(`[reaper] Expired ${allExpired.length} abandoned order(s) (${draftResult.length} DRAFT, ${awaitingResult.length} AWAITING_PAYMENT)`);
  }

  return { expired: allExpired.length };
}
