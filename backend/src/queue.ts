/**
 * queue.ts — Queue Engine
 *
 * enqueueOrder(orderId, opts, sql)
 *   The single entry-point for ALL transitions into status='QUEUED'.
 *   Called by:
 *     - ordersRoutes  : Razorpay polling / confirm-payment (AWAITING_PAYMENT/PAYMENT_PENDING → QUEUED)
 *     - managerRoutes : confirm-payment, resume, re-enqueue from NEEDS_REVIEW
 *     - webhookRoutes : Razorpay webhook (payment.link.paid)
 *     - agentRoutes   : /fail re-enqueue if attempts < 2
 *     - reaper        : orphaned/reaped QUEUED orders
 *
 * Printer selection:
 *   1. Eligible = enabled, not archived, heartbeat within 30 s, capability match.
 *   2. Pick the one with fewest QUEUED+PRINTING orders.
 *   3. Ties broken by oldest last_assigned_at (NULL sorts first = never assigned).
 *   4. No eligible printer → status=QUEUED, assigned_printer_id=NULL.
 *
 * rebalancePrinter(printerId, shopId)
 *   Called after a printer is disabled (fail, drain).
 *   Moves every QUEUED order assigned to that printer through enqueueOrder.
 *
 * All functions run inside a `withShop` or `withWorker` transaction provided
 * by the caller. They accept a `sql` tagged-template client directly.
 */

// postgres.js passes a TransactionSql (not the full Sql type) inside withShop callbacks.
// We type the sql parameter as the broadest compatible tagged-template function.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnySql = (strings: TemplateStringsArray, ...values: any[]) => Promise<any[]>;

/** Heartbeat must be fresher than this to be considered "online". */
const HEARTBEAT_TTL_MS = 30_000;

export interface EnqueueOpts {
  /** If true, sets priority=1 so this order jumps to the front of its printer's queue. */
  boost?: boolean;
  /** Who triggered the enqueue — stored in order_events. */
  actorType: 'student' | 'staff' | 'agent' | 'system' | 'gateway';
  /** UUID of the actor (null for system/gateway). */
  actorId?: string | null;
  /**
   * The order's current status must be in this list for the UPDATE to proceed.
   * Default: all statuses that legitimately transition to QUEUED.
   */
  allowedFromStatuses?: string[];
}

const DEFAULT_ALLOWED = [
  'DRAFT', 'AWAITING_PAYMENT', 'PAYMENT_PENDING',
  'ON_HOLD', 'NEEDS_REVIEW', 'QUEUED',
];

/**
 * Moves `orderId` to status='QUEUED', picks the best eligible printer,
 * and writes an order_events row.
 *
 * Must be called inside a `withShop(shopId, ...)` transaction (sql is shop-scoped).
 *
 * Returns the assigned printer id (or null if none available).
 */
export async function enqueueOrder(
  sql: AnySql,
  orderId: string,
  opts: EnqueueOpts,
): Promise<string | null> {
  const allowed = opts.allowedFromStatuses ?? DEFAULT_ALLOWED;
  const priority = opts.boost ? 1 : 0;

  // 1. Load the order (needs capability flags and shop_id for RLS)
  const [order] = await sql`
    SELECT id, shop_id, requires_color, requires_duplex, status
    FROM   orders
    WHERE  id = ${orderId}::uuid
  ` as [{ id: string; shopId: string; requiresColor: boolean; requiresDuplex: boolean; status: string } | undefined];

  if (!order) return null;                         // order not found
  if (!allowed.includes(order.status)) return null; // wrong status — no-op

  // 2. Find eligible printers
  const cutoff = new Date(Date.now() - HEARTBEAT_TTL_MS);
  const candidates = await sql`
    SELECT
      p.id,
      COUNT(o.id) FILTER (WHERE o.status IN ('QUEUED','PRINTING')) AS load,
      p.last_assigned_at
    FROM  printers p
    LEFT JOIN orders o ON o.assigned_printer_id = p.id
                      AND o.status IN ('QUEUED','PRINTING')
    WHERE p.shop_id   = ${order.shopId}::uuid
      AND p.enabled   = true
      AND p.archived_at IS NULL
      AND p.last_heartbeat >= ${cutoff}
      AND (${order.requiresColor}  = false OR p.supports_color  = true)
      AND (${order.requiresDuplex} = false OR p.supports_duplex = true)
    GROUP BY p.id, p.last_assigned_at
    ORDER BY load ASC, p.last_assigned_at ASC NULLS FIRST
    LIMIT 1
  ` as { id: string; load: number; lastAssignedAt: Date | null }[];

  const winner = candidates[0] ?? null;
  const assignedPrinterId = winner?.id ?? null;

  // 3. Transition order to QUEUED
  await sql`
    UPDATE orders
    SET status             = 'QUEUED',
        assigned_printer_id = ${assignedPrinterId}::uuid,
        queued_at           = now(),
        priority            = ${priority},
        held_at             = NULL,
        lease_expires_at    = NULL,
        claimed_by_printer_id = NULL
    WHERE id = ${orderId}::uuid
      AND status = ANY(${allowed}::text[])
  `;

  // 4. Touch printer assignment timestamp
  if (assignedPrinterId) {
    await sql`
      UPDATE printers SET last_assigned_at = now()
      WHERE id = ${assignedPrinterId}::uuid
    `;
  }

  // 5. Write audit event
  await writeOrderEvent(sql, {
    orderId,
    shopId:    order.shopId,
    actorType: opts.actorType,
    actorId:   opts.actorId ?? null,
    event:     'status:QUEUED',
    detail:    {
      assigned_printer_id: assignedPrinterId,
      priority,
      boost: !!opts.boost,
    },
  });

  return assignedPrinterId;
}

/**
 * After a printer is disabled (fail / drain), re-run enqueueOrder for all
 * QUEUED orders that were assigned to it. They will be re-assigned to another
 * eligible printer (or left unassigned).
 *
 * Must be called inside a `withShop(shopId, ...)` transaction.
 */
export async function rebalancePrinter(
  sql: AnySql,
  printerId: string,
  shopId: string,
): Promise<void> {
  // Load all QUEUED orders that are still assigned to the disabled printer
  const orphaned = await sql`
    SELECT id FROM orders
    WHERE  shop_id = ${shopId}::uuid
      AND  status  = 'QUEUED'
      AND  assigned_printer_id = ${printerId}::uuid
  ` as { id: string }[];

  for (const o of orphaned) {
    await enqueueOrder(sql, o.id, {
      actorType: 'system',
      allowedFromStatuses: ['QUEUED'], // only move if still QUEUED
    });
  }
}

// ── Audit trail ───────────────────────────────────────────────────────────────

export interface OrderEventOpts {
  orderId:   string;
  shopId:    string;
  actorType: 'student' | 'staff' | 'agent' | 'system' | 'gateway';
  actorId:   string | null;
  event:     string;
  detail?:   Record<string, unknown> | null;
}

/**
 * Append a row to order_events. Call inside a withShop/withWorker transaction.
 */
export async function writeOrderEvent(
  sql: AnySql,
  opts: OrderEventOpts,
): Promise<void> {
  await sql`
    INSERT INTO order_events (shop_id, order_id, actor_type, actor_id, event, detail)
    VALUES (
      ${opts.shopId}::uuid,
      ${opts.orderId}::uuid,
      ${opts.actorType},
      ${opts.actorId ?? null}::uuid,
      ${opts.event},
      ${opts.detail ? JSON.stringify(opts.detail) : null}
    )
  `;
}
