/**
 * routes/managerRoutes.ts
 *
 * All manager/staff-facing API routes.
 * Auth: sessionGuard + shopGuard (shop_members check, min 'staff' or 'owner').
 *
 * Queue & Orders
 *   GET  /api/shops/:slug/queue
 *   GET  /api/shops/:slug/stats
 *   POST /api/shops/:slug/orders/:orderId/confirm-payment
 *   POST /api/shops/:slug/orders/:orderId/reject-payment
 *   POST /api/shops/:slug/orders/:orderId/collect
 *
 * Printers
 *   GET    /api/shops/:slug/printers
 *   POST   /api/shops/:slug/printers
 *   PUT    /api/shops/:slug/printers/:id
 *   DELETE /api/shops/:slug/printers/:id
 *   POST   /api/shops/:slug/printers/:id/test-print
 *   GET    /api/shops/:slug/printers/:id/test-print/status
 *
 * Settings (owner only)
 *   GET  /api/shops/:slug/settings
 *   POST /api/shops/:slug/settings
 *   GET  /api/shops/:slug/razorpay   -- returns last 4 chars of key_id only
 *   POST /api/shops/:slug/razorpay   -- save/update Razorpay credentials
 *
 * Pricing Rules (owner only)
 *   GET  /api/shops/:slug/pricing-rules
 *   POST /api/shops/:slug/pricing-rules
 *
 * Staff & Invites (owner only)
 *   GET    /api/shops/:slug/members
 *   POST   /api/shops/:slug/invites
 *   DELETE /api/shops/:slug/members/:userId
 *
 * Agents (owner only)
 *   GET    /api/shops/:slug/agents
 *   POST   /api/shops/:slug/pairing-codes
 *   DELETE /api/shops/:slug/agents/:agentId
 */

import type { FastifyInstance } from 'fastify';
import { randomBytes, createHash } from 'node:crypto';
import { withShop }    from '../db.js';
import { shopGuard }   from '../middleware.js';
import { loadShopSecrets, encryptSecret, voidPaymentLink } from '../gateway.js';
import { enqueueOrder, writeOrderEvent }  from '../queue.js';

function sha256(s: string): string {
  return createHash('sha256').update(s).digest('hex');
}

export async function managerRoutes(app: FastifyInstance): Promise<void> {

  // ── Queue & Orders ─────────────────────────────────────────────────────────

  // GET /api/shops/:slug/queue
  app.get<{
    Params:      { slug: string };
    Querystring: { printerId?: string; page?: string; pageSize?: string };
  }>(
    '/api/shops/:slug/queue',
    { preHandler: [shopGuard('staff')] },
    async (request) => {
      const shopId    = request.shopId!;
      const printerId = request.query.printerId ?? 'all';
      const page      = Math.max(1, parseInt(request.query.page     ?? '1',  10));
      const pageSize  = Math.min(100, Math.max(1, parseInt(request.query.pageSize ?? '50', 10)));
      const since24h  = new Date(Date.now() - 24 * 60 * 60 * 1000);

      const ACTIVE = ['PRINTING', 'QUEUED', 'ON_HOLD', 'NEEDS_REVIEW', 'PAYMENT_PENDING', 'AWAITING_PAYMENT'];

      return withShop(shopId, async (sql) => {
        const printerFilter = printerId !== 'all'
          ? sql`AND (o.status = ANY(${ACTIVE}::text[]) OR o.claimed_by_printer_id = ${printerId}::uuid)`
          : sql``;

        const activeOrders = await sql<Record<string, unknown>[]>`
          SELECT
            o.*,
            u.name          AS student_name,
            u.phone         AS student_phone,
            p.name          AS printer_name,
            p.display_name  AS printer_display_name,
            pay.provider    AS pay_provider,
            pay.status      AS pay_status,
            (SELECT COALESCE(SUM(f.page_count * f.copies), 0)
             FROM order_files f WHERE f.order_id = o.id) AS total_pages
          FROM   orders o
          JOIN   users u   ON u.id = o.student_id
          LEFT JOIN printers p   ON p.id = o.claimed_by_printer_id
          LEFT JOIN payments pay ON pay.order_id = o.id AND pay.status IN ('pending','paid')
          WHERE  o.shop_id = ${shopId}::uuid
            AND  o.status = ANY(${ACTIVE}::text[])
          ORDER BY o.created_at ASC
        `;

        const historyOffset = (page - 1) * pageSize;
        const historyOrders = await sql<Record<string, unknown>[]>`
          SELECT
            o.*,
            u.name          AS student_name,
            u.phone         AS student_phone,
            p.name          AS printer_name,
            p.display_name  AS printer_display_name,
            pay.provider    AS pay_provider,
            pay.status      AS pay_status,
            (SELECT COALESCE(SUM(f.page_count * f.copies), 0)
             FROM order_files f WHERE f.order_id = o.id) AS total_pages
          FROM   orders o
          JOIN   users u   ON u.id = o.student_id
          LEFT JOIN printers p   ON p.id = o.claimed_by_printer_id
          LEFT JOIN payments pay ON pay.order_id = o.id AND pay.status IN ('pending','paid')
          WHERE  o.shop_id = ${shopId}::uuid
            AND  o.status != ANY(${ACTIVE}::text[])
            AND  o.created_at >= ${since24h}
            ${printerFilter}
          ORDER BY o.created_at DESC
          LIMIT  ${pageSize} OFFSET ${historyOffset}
        `;

        const [historyCount] = await sql<[{ c: number }]>`
          SELECT COUNT(*) AS c FROM orders o
          WHERE  o.shop_id = ${shopId}::uuid
            AND  o.status != ANY(${ACTIVE}::text[])
            AND  o.created_at >= ${since24h}
            ${printerFilter}
        `;

        const now = Date.now();
        const enrich = (o: Record<string, unknown>): Record<string, unknown> => ({
          ...o,
          totalPages:  Number(o['totalPages'] ?? 0),
          age_minutes: Math.floor((now - new Date(o['createdAt'] as string).getTime()) / 60_000),
        });

        const allActive  = activeOrders.map(enrich);
        const allHistory = historyOrders.map(enrich);

        const colorQueued = allActive.filter(o =>
          o['status'] === 'QUEUED' && o['requiresColor']
        ).length;
        const [colorCount] = await sql<[{ c: number }]>`
          SELECT COUNT(*) AS c FROM printers
          WHERE shop_id = ${shopId}::uuid AND enabled = true AND supports_color = true AND archived_at IS NULL
        `;

        return {
          active:          allActive,
          history:         allHistory,
          historyTotal:    Number(historyCount?.c ?? 0),
          page,
          pageSize,
          orders:          [...allActive, ...allHistory],
          pendingPayments: allActive.filter(o => o['status'] === 'PAYMENT_PENDING'),
          warnings: {
            colorOrdersWithNoPrinter: (colorCount?.c ?? 0) === 0 ? colorQueued : 0,
          },
        };
      });
    }
  );


  // GET /api/shops/:slug/stats
  app.get<{
    Params:      { slug: string };
    Querystring: { range?: string; year?: string };
  }>(
    '/api/shops/:slug/stats',
    { preHandler: [shopGuard('staff')] },
    async (request) => {
      const shopId = request.shopId!;
      const range  = request.query.range;
      const year   = parseInt(request.query.year ?? String(new Date().getFullYear()), 10);
      const start  = new Date(); start.setHours(0, 0, 0, 0);

      return withShop(shopId, async (sql) => {
        const [totals] = await sql<[{ orders: number; revenue: number }]>`
          SELECT COUNT(*) AS orders, COALESCE(SUM(price), 0) AS revenue
          FROM orders
          WHERE status NOT IN ('DRAFT','CANCELLED','EXPIRED') AND created_at >= ${start}
        `;

        const [pages] = await sql<[{ c: number }]>`
          SELECT COALESCE(SUM(f.page_count * f.copies), 0) AS c
          FROM   order_files f
          JOIN   orders o ON o.id = f.order_id
          WHERE  o.status NOT IN ('DRAFT','CANCELLED','EXPIRED') AND o.created_at >= ${start}
        `;

        const byPayment = await sql<{ method: string; cnt: number; rev: number }[]>`
          SELECT payment_provider AS method, COUNT(*) AS cnt, COALESCE(SUM(price), 0) AS rev
          FROM orders
          WHERE status NOT IN ('DRAFT','CANCELLED','EXPIRED') AND created_at >= ${start}
          GROUP BY payment_provider
        `;

        const byPrinter = await sql<{ printer: string; cnt: number; rev: number }[]>`
          SELECT p.display_name AS printer, COUNT(*) AS cnt, COALESCE(SUM(o.price), 0) AS rev
          FROM   orders o
          JOIN   printers p ON p.id = o.claimed_by_printer_id
          WHERE  o.status IN ('READY','COLLECTED') AND o.created_at >= ${start}
          GROUP BY p.id, p.display_name
        `;

        // Revenue this month (always returned)
        const monthStart = new Date(); monthStart.setDate(1); monthStart.setHours(0, 0, 0, 0);
        const [monthTotals] = await sql<[{ revenue: number }]>`
          SELECT COALESCE(SUM(price), 0) AS revenue
          FROM orders
          WHERE shop_id = ${shopId}::uuid
            AND status IN ('QUEUED','PRINTING','READY','COLLECTED')
            AND created_at >= ${monthStart}
        `;

        const base = {
          totalOrders:      Number(totals?.orders  ?? 0),
          totalRevenue:     Number(totals?.revenue ?? 0),
          totalPages:       Number(pages?.c        ?? 0),
          totalRevenueMonth: Number(monthTotals?.revenue ?? 0),
          byPaymentMethod:  byPayment,
          byPrinter,
        };

        if (range === 'month') {
          const dailyRevenue = await sql<{ date: string; revenue: string }[]>`
            SELECT
              TO_CHAR(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS date,
              COALESCE(SUM(price), 0) AS revenue
            FROM orders
            WHERE shop_id = ${shopId}::uuid
              AND status IN ('QUEUED','PRINTING','READY','COLLECTED')
              AND created_at >= date_trunc('month', now())
              AND created_at <  date_trunc('month', now()) + interval '1 month'
            GROUP BY TO_CHAR(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD')
            ORDER BY date
          `;

          const [colourSplitRow] = await sql<[{ bw: string; color: string }]>`
            SELECT
              COALESCE(SUM(price) FILTER (WHERE requires_color = false), 0) AS bw,
              COALESCE(SUM(price) FILTER (WHERE requires_color = true),  0) AS color
            FROM orders
            WHERE shop_id = ${shopId}::uuid
              AND status IN ('QUEUED','PRINTING','READY','COLLECTED')
              AND created_at >= date_trunc('month', now())
          `;

          return {
            ...base,
            dailyRevenue: dailyRevenue.map(r => ({
              date:    r.date,
              revenue: Number(r.revenue),
            })),
            colourSplit: {
              bw:    Number(colourSplitRow?.bw    ?? 0),
              color: Number(colourSplitRow?.color ?? 0),
            },
          };
        }

        if (range === 'year') {
          const monthlyRevenue = await sql<{ month: number; revenue: string }[]>`
            SELECT
              EXTRACT(MONTH FROM created_at)::int AS month,
              COALESCE(SUM(price), 0) AS revenue
            FROM orders
            WHERE shop_id = ${shopId}::uuid
              AND status IN ('QUEUED','PRINTING','READY','COLLECTED')
              AND EXTRACT(YEAR FROM created_at) = ${year}
            GROUP BY EXTRACT(MONTH FROM created_at)
            ORDER BY month
          `;

          return {
            ...base,
            monthlyRevenue: monthlyRevenue.map(r => ({
              month:   Number(r.month),
              revenue: Number(r.revenue),
            })),
          };
        }

        return base;
      });
    }
  );


  // POST /api/shops/:slug/orders/:orderId/confirm-payment
  app.post<{ Params: { slug: string; orderId: string } }>(
    '/api/shops/:slug/orders/:orderId/confirm-payment',
    { preHandler: [shopGuard('staff')] },
    async (request, reply) => {
      const shopId   = request.shopId!;
      const userId   = request.user!.id;
      const { orderId } = request.params;

      const result = await withShop(shopId, async (sql) => {
        const [order] = await sql<[{ id: string; status: string }?]>`
          SELECT id, status FROM orders WHERE id = ${orderId}::uuid
        `;
        if (!order) return { notFound: true };
        if (order.status !== 'PAYMENT_PENDING') {
          return { error: 'Order is not awaiting payment confirmation' };
        }
        await sql`
          UPDATE orders SET status = 'QUEUED', queued_at = now()
          WHERE id = ${orderId}::uuid
        `;
        await sql`
          UPDATE payments
          SET status = 'paid', confirmed_by = ${userId}::uuid, confirmed_at = now()
          WHERE order_id = ${orderId}::uuid AND status = 'pending'
        `;
        await enqueueOrder(sql, orderId, {
          actorType: 'staff',
          actorId:   userId,
          allowedFromStatuses: ['QUEUED'],
        });
        return { ok: true, status: 'QUEUED' };
      });

      if ((result as { notFound?: boolean }).notFound)
        return reply.code(404).send({ error: 'Order not found' });
      if ((result as { error?: string }).error)
        return reply.code(409).send({ error: (result as { error: string }).error });
      return result;
    }
  );


  // POST /api/shops/:slug/orders/:orderId/reject-payment
  app.post<{ Params: { slug: string; orderId: string } }>(
    '/api/shops/:slug/orders/:orderId/reject-payment',
    { preHandler: [shopGuard('staff')] },
    async (request, reply) => {
      const shopId  = request.shopId!;
      const { orderId } = request.params;

      const result = await withShop(shopId, async (sql) => {
        const [order] = await sql<[{ id: string; status: string }?]>`
          SELECT id, status FROM orders WHERE id = ${orderId}::uuid
        `;
        if (!order) return { notFound: true };
        if (order.status !== 'PAYMENT_PENDING') {
          return { error: 'Order is not awaiting payment confirmation' };
        }
        await sql`UPDATE orders   SET status    = 'CANCELLED' WHERE id = ${orderId}::uuid`;
        await sql`UPDATE payments SET status = 'rejected' WHERE order_id = ${orderId}::uuid AND status = 'pending'`;
        return { ok: true, status: 'CANCELLED' };
      });

      if ((result as { notFound?: boolean }).notFound)
        return reply.code(404).send({ error: 'Order not found' });
      if ((result as { error?: string }).error)
        return reply.code(409).send({ error: (result as { error: string }).error });
      return result;
    }
  );


  // POST /api/shops/:slug/orders/:orderId/collect
  app.post<{ Params: { slug: string; orderId: string } }>(
    '/api/shops/:slug/orders/:orderId/collect',
    { preHandler: [shopGuard('staff')] },
    async (request, reply) => {
      const shopId      = request.shopId!;
      const { orderId } = request.params;

      const row = await withShop(shopId, async (sql) => {
        const rows = await sql<{ id: string }[]>`
          UPDATE orders SET status = 'COLLECTED'
          WHERE id = ${orderId}::uuid AND status = 'READY'
          RETURNING id
        `;
        if (rows.length > 0) {
          await writeOrderEvent(sql, {
            orderId, shopId, actorType: 'staff', actorId: request.user!.id,
            event: 'status:COLLECTED',
            detail: {},
          });
        }
        return rows[0];
      });

      if (!row) return reply.code(409).send({ error: 'Order is not in READY status' });
      return { ok: true };
    }
  );


  // POST /api/shops/:slug/orders/:orderId/hold
  app.post<{ Params: { slug: string; orderId: string } }>(
    '/api/shops/:slug/orders/:orderId/hold',
    { preHandler: [shopGuard('staff')] },
    async (request, reply) => {
      const shopId      = request.shopId!;
      const userId      = request.user!.id;
      const { orderId } = request.params;

      const row = await withShop(shopId, async (sql) => {
        const rows = await sql`
          UPDATE orders
          SET status = 'ON_HOLD', held_at = now(), assigned_printer_id = NULL
          WHERE id = ${orderId}::uuid AND status = 'QUEUED'
          RETURNING id
        `;
        const updated = (rows as unknown as { id: string }[])[0];
        if (updated) {
          await writeOrderEvent(sql, {
            orderId, shopId,
            actorType: 'staff', actorId: userId,
            event: 'hold',
          });
        }
        return updated;
      });

      if (!row) return reply.code(409).send({ error: 'Order is not in QUEUED status (cannot hold PRINTING orders)' });
      return { ok: true };
    }
  );


  // POST /api/shops/:slug/orders/:orderId/resume
  app.post<{ Params: { slug: string; orderId: string } }>(
    '/api/shops/:slug/orders/:orderId/resume',
    { preHandler: [shopGuard('staff')] },
    async (request, reply) => {
      const shopId      = request.shopId!;
      const userId      = request.user!.id;
      const { orderId } = request.params;

      const result = await withShop(shopId, async (sql) => {
        const [order] = await sql<[{ id: string; status: string }?]>`
          SELECT id, status FROM orders WHERE id = ${orderId}::uuid
        `;
        if (!order) return { notFound: true };
        if (order.status !== 'ON_HOLD') return { error: `Order is not ON_HOLD (current: ${order.status})` };

        await writeOrderEvent(sql, {
          orderId, shopId, actorType: 'staff', actorId: userId, event: 'resume',
        });
        await enqueueOrder(sql, orderId, {
          boost:               true,
          actorType:           'staff',
          actorId:             userId,
          allowedFromStatuses: ['ON_HOLD'],
        });
        return { ok: true };
      });

      if ((result as { notFound?: boolean }).notFound)
        return reply.code(404).send({ error: 'Order not found' });
      if ((result as { error?: string }).error)
        return reply.code(409).send({ error: (result as { error: string }).error });
      return result;
    }
  );


  // POST /api/shops/:slug/orders/:orderId/cancel
  app.post<{
    Params: { slug: string; orderId: string };
    Body:   { reason?: string };
  }>(
    '/api/shops/:slug/orders/:orderId/cancel',
    { preHandler: [shopGuard('staff')] },
    async (request, reply) => {
      const shopId      = request.shopId!;
      const userId      = request.user!.id;
      const { orderId } = request.params;
      const reason      = (request.body as { reason?: string })?.reason ?? null;

      const CANCELLABLE = ['DRAFT','AWAITING_PAYMENT','PAYMENT_PENDING','QUEUED','ON_HOLD','NEEDS_REVIEW'];
      const TERMINAL    = ['PRINTING','READY','COLLECTED','CANCELLED','FAILED','EXPIRED'];

      const result = await withShop(shopId, async (sql) => {
        const [order] = await sql<[{
          id: string; status: string; paymentProvider: string | null;
        }?]>`
          SELECT id, status, payment_provider FROM orders WHERE id = ${orderId}::uuid
        `;
        if (!order) return { notFound: true };
        if (TERMINAL.includes(order.status) || !CANCELLABLE.includes(order.status)) {
          return { conflict: `Cannot cancel an order in ${order.status} status` };
        }

        const needsRefund = ['QUEUED','ON_HOLD','NEEDS_REVIEW'].includes(order.status)
          && ['gateway','direct_upi'].includes(order.paymentProvider ?? '');

        await sql`
          UPDATE orders
          SET status        = 'CANCELLED',
              cancelled_by  = 'staff',
              cancel_reason = ${reason},
              refund_status = ${needsRefund ? 'required' : null}
          WHERE id = ${orderId}::uuid
        `;

        if (order.status === 'AWAITING_PAYMENT' && order.paymentProvider === 'gateway') {
          const [payRow] = await sql<[{ gatewayPaymentLinkId: string | null }?]>`
            SELECT gateway_payment_link_id FROM payments
            WHERE order_id = ${orderId}::uuid AND status = 'pending'
            LIMIT 1
          `;
          if (payRow?.gatewayPaymentLinkId) {
            const secrets = await loadShopSecrets(sql, shopId);
            if (secrets) {
              voidPaymentLink(secrets, payRow.gatewayPaymentLinkId).catch(
                (err: unknown) => console.error('[cancel] voidPaymentLink failed:', err)
              );
            }
          }
        }

        await writeOrderEvent(sql, {
          orderId, shopId, actorType: 'staff', actorId: userId,
          event: 'cancel',
          detail: { reason, refund_required: needsRefund },
        });

        return { ok: true, refundRequired: needsRefund };
      });

      if ((result as { notFound?: boolean }).notFound)
        return reply.code(404).send({ error: 'Order not found' });
      if ((result as { conflict?: string }).conflict)
        return reply.code(409).send({ error: (result as { conflict: string }).conflict });
      return result;
    }
  );


  // POST /api/shops/:slug/orders/:orderId/reenqueue
  app.post<{ Params: { slug: string; orderId: string } }>(
    '/api/shops/:slug/orders/:orderId/reenqueue',
    { preHandler: [shopGuard('staff')] },
    async (request, reply) => {
      const shopId      = request.shopId!;
      const userId      = request.user!.id;
      const { orderId } = request.params;

      const result = await withShop(shopId, async (sql) => {
        const [order] = await sql<[{ id: string; status: string }?]>`
          SELECT id, status FROM orders WHERE id = ${orderId}::uuid
        `;
        if (!order) return { notFound: true };
        if (order.status !== 'NEEDS_REVIEW') {
          return { error: `Order is not in NEEDS_REVIEW (current: ${order.status})` };
        }
        await writeOrderEvent(sql, {
          orderId, shopId, actorType: 'staff', actorId: userId, event: 'reenqueue',
        });
        await enqueueOrder(sql, orderId, {
          actorType:           'staff',
          actorId:             userId,
          allowedFromStatuses: ['NEEDS_REVIEW'],
        });
        return { ok: true };
      });

      if ((result as { notFound?: boolean }).notFound)
        return reply.code(404).send({ error: 'Order not found' });
      if ((result as { error?: string }).error)
        return reply.code(409).send({ error: (result as { error: string }).error });
      return result;
    }
  );


  // ── Printers ────────────────────────────────────────────────────────────────

  // GET /api/shops/:slug/printers
  app.get<{ Params: { slug: string } }>(
    '/api/shops/:slug/printers',
    { preHandler: [shopGuard('staff')] },
    async (request) => {
      const shopId = request.shopId!;

      return withShop(shopId, async (sql) => {
        const printers = await sql<Record<string, unknown>[]>`
          SELECT * FROM printers
          WHERE shop_id = ${shopId}::uuid AND archived_at IS NULL
          ORDER BY created_at ASC
        `;

        const now = Date.now();
        const enriched = await Promise.all(printers.map(async (p) => {
          const [isPrinting] = await sql<[{ c: number }]>`
            SELECT COUNT(*) AS c FROM orders
            WHERE claimed_by_printer_id = ${p['id'] as string}::uuid AND status = 'PRINTING'
          `;
          const [queueCount] = await sql<[{ c: number }]>`
            SELECT COUNT(*) AS c FROM orders
            WHERE claimed_by_printer_id = ${p['id'] as string}::uuid AND status = 'QUEUED'
          `;

          const lastHb       = p['lastHeartbeat'] ? new Date(p['lastHeartbeat'] as string).getTime() : null;
          const lastReported = p['lastReportedAt'] ? new Date(p['lastReportedAt'] as string).getTime() : null;
          const agentAlive   = lastReported && (now - lastReported) < 60_000;
          const hbFresh      = lastHb && (now - lastHb) < 30_000;

          let liveStatus = 'not_connected';
          if (agentAlive) {
            liveStatus = hbFresh ? ((isPrinting?.c ?? 0) > 0 ? 'printing' : 'idle') : 'offline';
          }

          const setupStatus = (p['agentReported'] && !p['ownerConfigured']) ? 'needs_setup' : 'configured';
          const lastReportedMs = lastReported ?? 0;
          const minutesSince = lastReportedMs ? Math.floor((now - lastReportedMs) / 60_000) : null;

          return {
            ...p,
            live_status:   liveStatus,
            is_printing:   (isPrinting?.c ?? 0) > 0,
            queue_count:   Number(queueCount?.c ?? 0),
            status:        setupStatus,
            minutes_since: minutesSince,
          };
        }));

        return { printers: enriched };
      });
    }
  );


  // POST /api/shops/:slug/printers
  app.post<{
    Params: { slug: string };
    Body: { name: string; displayName: string; supportsColor?: boolean; supportsDuplex?: boolean; osPrinterName?: string };
  }>(
    '/api/shops/:slug/printers',
    { preHandler: [shopGuard('staff')] },
    async (request, reply) => {
      const shopId = request.shopId!;
      const { name, displayName, supportsColor, supportsDuplex, osPrinterName } = request.body ?? {} as typeof request.body;

      if (!name?.trim() || !displayName?.trim()) {
        return reply.code(400).send({ error: 'name and displayName are required' });
      }

      const printer = await withShop(shopId, async (sql) => {
        const [row] = await sql`
          INSERT INTO printers
            (shop_id, name, display_name, supports_color, supports_duplex, os_printer_name, enabled)
          VALUES (
            ${shopId}::uuid, ${name.trim()}, ${displayName.trim()},
            ${!!supportsColor}, ${!!supportsDuplex},
            ${osPrinterName?.trim() || null}, false
          )
          RETURNING *
        `.catch(() => { throw Object.assign(new Error('Duplicate'), { code: 409 }); });
        return row;
      }).catch(err => {
        if (err.code === 409) return null;
        throw err;
      });

      if (!printer) return reply.code(409).send({ error: 'A printer with that internal name already exists' });
      return { printer };
    }
  );


  // PUT /api/shops/:slug/printers/:id
  app.put<{
    Params: { slug: string; id: string };
    Body: {
      displayName?: string;
      displayNameCustom?: string;
      supportsColor?: boolean;
      supportsDuplex?: boolean;
      enabled?: boolean;
      osPrinterName?: string;
      acceptsBw?: boolean;
      acceptsColor?: boolean;
      acceptsSingle?: boolean;
      acceptsDouble?: boolean;
      acceptingJobs?: boolean;
    };
  }>(
    '/api/shops/:slug/printers/:id',
    { preHandler: [shopGuard('staff')] },
    async (request, reply) => {
      const shopId = request.shopId!;
      const { id } = request.params;
      const body   = request.body ?? {};

      const fields: Record<string, unknown> = {};
      if (body.displayName      !== undefined) fields['display_name']      = body.displayName;
      if (body.displayNameCustom !== undefined) fields['display_name_custom'] = body.displayNameCustom || null;
      if (body.supportsColor    !== undefined) fields['supports_color']    = !!body.supportsColor;
      if (body.supportsDuplex   !== undefined) fields['supports_duplex']   = !!body.supportsDuplex;
      if (body.enabled          !== undefined) fields['enabled']           = !!body.enabled;
      if (body.osPrinterName    !== undefined) fields['os_printer_name']   = body.osPrinterName?.trim() || null;
      if (body.acceptsBw        !== undefined) fields['accepts_bw']        = !!body.acceptsBw;
      if (body.acceptsColor     !== undefined) fields['accepts_color']     = !!body.acceptsColor;
      if (body.acceptsSingle    !== undefined) fields['accepts_single']    = !!body.acceptsSingle;
      if (body.acceptsDouble    !== undefined) fields['accepts_double']    = !!body.acceptsDouble;
      if (body.acceptingJobs    !== undefined) fields['accepting_jobs']    = !!body.acceptingJobs;

      if (body.supportsColor !== undefined || body.supportsDuplex !== undefined) {
        fields['owner_configured'] = true;
      }

      if (Object.keys(fields).length === 0) {
        return reply.code(400).send({ error: 'No fields to update' });
      }

      if (fields['enabled'] === true && !fields['os_printer_name']) {
        const existing = await withShop(shopId, async (sql) => {
          const [p] = await sql<[{ osPrinterName: string | null }?]>`
            SELECT os_printer_name FROM printers
            WHERE id = ${id}::uuid AND shop_id = ${shopId}::uuid AND archived_at IS NULL
          `;
          return p;
        });
        if (!existing) return reply.code(404).send({ error: 'Printer not found' });
        if (!existing.osPrinterName) {
          return reply.code(400).send({ error: 'Cannot enable printer: os_printer_name is not set.' });
        }
      }

      const printer = await withShop(shopId, async (sql) => {
        const allowedCols = [
          'display_name', 'display_name_custom', 'supports_color', 'supports_duplex',
          'enabled', 'os_printer_name', 'owner_configured',
          'accepts_bw', 'accepts_color', 'accepts_single', 'accepts_double', 'accepting_jobs',
        ];
        const keys = Object.keys(fields);
        for (const k of keys) if (!allowedCols.includes(k)) throw new Error(`Unexpected field: ${k}`);
        const setClauses = keys.map((k, i) => `${k} = $${i + 1}`).join(', ');
        const vals = Object.values(fields);
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const [row] = await sql.unsafe(
          `UPDATE printers SET ${setClauses} WHERE id = $${keys.length + 1}::uuid AND shop_id = $${keys.length + 2}::uuid RETURNING *`,
          [...vals, id, shopId] as any[]
        );
        return row;
      });

      if (!printer) return reply.code(404).send({ error: 'Printer not found' });
      return { printer };
    }
  );


  // DELETE /api/shops/:slug/printers/:id
  app.delete<{ Params: { slug: string; id: string } }>(
    '/api/shops/:slug/printers/:id',
    { preHandler: [shopGuard('staff')] },
    async (request, reply) => {
      const shopId = request.shopId!;
      const [row] = await withShop(shopId, async (sql) =>
        sql<{ id: string }[]>`
          UPDATE printers SET archived_at = now(), enabled = false
          WHERE id = ${request.params.id}::uuid AND shop_id = ${shopId}::uuid AND archived_at IS NULL
          RETURNING id
        `
      );
      if (!row) return reply.code(404).send({ error: 'Printer not found' });
      return { ok: true };
    }
  );


  // POST /api/shops/:slug/printers/:id/drain
  app.post<{ Params: { slug: string; id: string } }>(
    '/api/shops/:slug/printers/:id/drain',
    { preHandler: [shopGuard('staff')] },
    async (request, reply) => {
      const shopId    = request.shopId!;
      const printerId = request.params.id;

      const result = await withShop(shopId, async (sql) => {
        const [printer] = await sql<[{ id: string; enabled: boolean }?]>`
          SELECT id, enabled FROM printers
          WHERE id = ${printerId}::uuid AND shop_id = ${shopId}::uuid AND archived_at IS NULL
        `;
        if (!printer) return { notFound: true };
        await sql`UPDATE printers SET enabled = false WHERE id = ${printerId}::uuid AND shop_id = ${shopId}::uuid`;
        const moved = await sql<{ id: string }[]>`
          UPDATE orders
          SET claimed_by_printer_id = NULL, lease_expires_at = NULL
          WHERE shop_id              = ${shopId}::uuid
            AND claimed_by_printer_id = ${printerId}::uuid
            AND status               = 'QUEUED'
          RETURNING id
        `;
        return { ok: true, disabledPrinterId: printerId, requeued: moved.length };
      });

      if ((result as { notFound?: boolean }).notFound) {
        return reply.code(404).send({ error: 'Printer not found' });
      }
      return result;
    }
  );


  // POST /api/shops/:slug/printers/:id/test-print
  app.post<{ Params: { slug: string; id: string } }>(
    '/api/shops/:slug/printers/:id/test-print',
    { preHandler: [shopGuard('staff')] },
    async (request, reply) => {
      const shopId = request.shopId!;

      const printer = await withShop(shopId, async (sql) => {
        const [p] = await sql<[{ id: string; displayName: string; agentReported: boolean }?]>`
          SELECT id, display_name, agent_reported FROM printers
          WHERE id = ${request.params.id}::uuid AND shop_id = ${shopId}::uuid AND archived_at IS NULL
        `;
        return p;
      });

      if (!printer) return reply.code(404).send({ error: 'Printer not found' });
      if (!printer.agentReported) {
        return reply.code(400).send({
          error: 'This printer has not been detected by the agent yet. Launch the CampusPrint desktop app.',
        });
      }

      const job = await withShop(shopId, async (sql) => {
        await sql`
          UPDATE test_print_jobs SET status = 'cancelled'
          WHERE printer_id = ${printer.id}::uuid AND shop_id = ${shopId}::uuid AND status = 'pending'
        `;
        const [row] = await sql<{ id: string }[]>`
          INSERT INTO test_print_jobs (shop_id, printer_id, status)
          VALUES (${shopId}::uuid, ${printer.id}::uuid, 'pending')
          RETURNING id
        `;
        return row;
      });

      return {
        ok: true, jobId: job.id,
        message: `Test page queued for "${printer.displayName}" — the agent will print it shortly.`,
      };
    }
  );


  // GET /api/shops/:slug/printers/:id/test-print/status
  app.get<{ Params: { slug: string; id: string } }>(
    '/api/shops/:slug/printers/:id/test-print/status',
    { preHandler: [shopGuard('staff')] },
    async (request) => {
      const shopId = request.shopId!;
      const [job] = await withShop(shopId, async (sql) =>
        sql`
          SELECT * FROM test_print_jobs
          WHERE printer_id = ${request.params.id}::uuid AND shop_id = ${shopId}::uuid
          ORDER BY created_at DESC LIMIT 1
        `
      );
      return { job: job ?? null };
    }
  );


  // ── Payments ───────────────────────────────────────────────────────────────

  // GET /api/shops/:slug/payments?tab=pending|paid|cancelled&page=1&pageSize=50
  app.get<{
    Params:      { slug: string };
    Querystring: { tab?: string; page?: string; pageSize?: string };
  }>(
    '/api/shops/:slug/payments',
    { preHandler: [shopGuard('staff')] },
    async (request) => {
      const shopId   = request.shopId!;
      const tab      = (request.query.tab ?? 'pending') as 'pending' | 'paid' | 'cancelled';
      const page     = Math.max(1, parseInt(request.query.page ?? '1', 10));
      const pageSize = Math.min(100, Math.max(1, parseInt(request.query.pageSize ?? '50', 10)));

      return withShop(shopId, async (sql) => {
        const [counts] = await sql<[{
          pending:   number;
          paid:      number;
          cancelled: number;
        }]>`
          SELECT
            COUNT(*) FILTER (WHERE o.status = 'PAYMENT_PENDING')    AS pending,
            COUNT(*) FILTER (WHERE p.status = 'paid')               AS paid,
            COUNT(*) FILTER (WHERE o.status = 'CANCELLED')          AS cancelled
          FROM orders o
          LEFT JOIN payments p ON p.order_id = o.id AND p.status IN ('pending','paid')
          WHERE o.shop_id = ${shopId}::uuid
            AND o.payment_provider IS NOT NULL
        `;

        let rows: Record<string, unknown>[];

        if (tab === 'pending') {
          rows = await sql<Record<string, unknown>[]>`
            SELECT
              o.id           AS order_id,
              o.token,
              o.status       AS order_status,
              o.price,
              o.payment_provider,
              o.created_at,
              o.requires_color,
              u.name         AS student_name,
              u.phone        AS student_phone,
              p.id           AS payment_id,
              p.status       AS payment_status,
              p.amount,
              (SELECT COALESCE(SUM(f.page_count * f.copies), 0)
               FROM order_files f WHERE f.order_id = o.id) AS total_pages
            FROM orders o
            JOIN   users u ON u.id = o.student_id
            LEFT JOIN payments p ON p.order_id = o.id AND p.status = 'pending'
            WHERE o.shop_id = ${shopId}::uuid
              AND o.status = 'PAYMENT_PENDING'
            ORDER BY o.created_at ASC
          `;
        } else if (tab === 'paid') {
          const offset = (page - 1) * pageSize;
          rows = await sql<Record<string, unknown>[]>`
            SELECT
              o.id           AS order_id,
              o.token,
              o.status       AS order_status,
              o.price,
              o.payment_provider,
              o.created_at,
              u.name         AS student_name,
              u.phone        AS student_phone,
              p.id           AS payment_id,
              p.status       AS payment_status,
              p.amount,
              p.confirmed_at,
              confirmer.name AS confirmed_by_name
            FROM orders o
            JOIN   users u ON u.id = o.student_id
            LEFT JOIN payments p ON p.order_id = o.id AND p.status = 'paid'
            LEFT JOIN users confirmer ON confirmer.id = p.confirmed_by
            WHERE o.shop_id = ${shopId}::uuid
              AND p.status = 'paid'
            ORDER BY p.confirmed_at DESC NULLS LAST, o.created_at DESC
            LIMIT ${pageSize} OFFSET ${offset}
          `;
        } else {
          const offset = (page - 1) * pageSize;
          rows = await sql<Record<string, unknown>[]>`
            SELECT
              o.id           AS order_id,
              o.token,
              o.status       AS order_status,
              o.price,
              o.payment_provider,
              o.created_at,
              o.updated_at,
              o.refund_status,
              u.name         AS student_name,
              u.phone        AS student_phone
            FROM orders o
            JOIN   users u ON u.id = o.student_id
            WHERE o.shop_id = ${shopId}::uuid
              AND o.status = 'CANCELLED'
              AND o.payment_provider IS NOT NULL
            ORDER BY o.updated_at DESC
            LIMIT ${pageSize} OFFSET ${offset}
          `;
        }

        return {
          tab,
          counts: {
            pending:   Number(counts?.pending   ?? 0),
            paid:      Number(counts?.paid      ?? 0),
            cancelled: Number(counts?.cancelled ?? 0),
          },
          page,
          pageSize,
          rows,
        };
      });
    }
  );


  // ── Settings (owner only) ──────────────────────────────────────────────────

  // GET /api/shops/:slug/settings
  app.get<{ Params: { slug: string } }>(
    '/api/shops/:slug/settings',
    { preHandler: [shopGuard('staff')] },
    async (request) => {
      const shopId = request.shopId!;
      const rows = await withShop(shopId, async (sql) =>
        sql<{ key: string; value: string }[]>`
          SELECT key, value FROM shop_settings WHERE shop_id = ${shopId}::uuid
        `
      );
      return Object.fromEntries(rows.map(r => [r.key, r.value]));
    }
  );


  // POST /api/shops/:slug/settings
  app.post<{ Params: { slug: string }; Body: Record<string, string> }>(
    '/api/shops/:slug/settings',
    { preHandler: [shopGuard('owner')] },
    async (request) => {
      const shopId  = request.shopId!;
      const updates = request.body ?? {};

      const ALLOWED = new Set([
        'price_bw_per_page', 'price_color_per_page', 'paused',
        'shop_upi_id', 'enable_gateway', 'enable_upi', 'enable_pay_on_desk',
        'retention_hours', 'shop_name',
      ]);

      await withShop(shopId, async (sql) => {
        for (const [k, v] of Object.entries(updates)) {
          if (!ALLOWED.has(k) || typeof v !== 'string') continue;
          await sql`
            INSERT INTO shop_settings (shop_id, key, value)
            VALUES (${shopId}::uuid, ${k}, ${v})
            ON CONFLICT (shop_id, key) DO UPDATE SET value = EXCLUDED.value
          `;
        }
      });

      return { ok: true };
    }
  );


  // GET /api/shops/:slug/razorpay
  app.get<{ Params: { slug: string } }>(
    '/api/shops/:slug/razorpay',
    { preHandler: [shopGuard('owner')] },
    async (request) => {
      const shopId = request.shopId!;
      let secrets = null;
      try {
        secrets = await withShop(shopId, async (sql) => loadShopSecrets(sql, shopId));
      } catch { /* not configured */ }
      if (!secrets) return { configured: false, keyId: null, hasSecret: false };
      return {
        configured:        true,
        keyId:             secrets.keyId,
        keyIdLast4:        secrets.keyId.slice(-4),
        hasSecret:         true,
        webhookConfigured: !!secrets.webhookSecret,
      };
    }
  );


  // POST /api/shops/:slug/razorpay
  app.post<{
    Params: { slug: string };
    Body: { keyId?: string; keySecret?: string; webhookSecret?: string };
  }>(
    '/api/shops/:slug/razorpay',
    { preHandler: [shopGuard('owner')] },
    async (request, reply) => {
      const shopId = request.shopId!;
      const { keyId, keySecret, webhookSecret } = request.body ?? {};

      if (!keyId && !keySecret && !webhookSecret) {
        return reply.code(400).send({ error: 'At least one field (keyId, keySecret, webhookSecret) is required' });
      }

      await withShop(shopId, async (sql) => {
        const razorpaySecretEnc = keySecret     ? encryptSecret(keySecret)     : undefined;
        const webhookSecretEnc  = webhookSecret ? encryptSecret(webhookSecret) : undefined;
        const existing = await sql`SELECT shop_id FROM shop_secrets WHERE shop_id = ${shopId}::uuid`;

        if (existing.length > 0) {
          const updates: string[] = [];
          if (keyId)             updates.push(`razorpay_key_id = '${keyId.replace(/'/g, "''")}'`);
          if (razorpaySecretEnc) updates.push(`razorpay_secret_enc = '${razorpaySecretEnc.replace(/'/g, "''")}'`);
          if (webhookSecretEnc)  updates.push(`webhook_secret_enc = '${webhookSecretEnc.replace(/'/g, "''")}'`);
          updates.push(`updated_at = now()`);
          await sql.unsafe(
            `UPDATE shop_secrets SET ${updates.join(', ')} WHERE shop_id = $1::uuid`,
            [shopId]
          );
        } else {
          await sql`
            INSERT INTO shop_secrets (shop_id, razorpay_key_id, razorpay_secret_enc, webhook_secret_enc)
            VALUES (
              ${shopId}::uuid,
              ${keyId ?? null},
              ${razorpaySecretEnc ?? null},
              ${webhookSecretEnc  ?? null}
            )
          `;
        }
      });

      return { ok: true };
    }
  );


  // ── Pricing Rules (owner only) ─────────────────────────────────────────────

  // GET /api/shops/:slug/pricing-rules
  app.get<{ Params: { slug: string } }>(
    '/api/shops/:slug/pricing-rules',
    { preHandler: [shopGuard('owner')] },
    async (request) => {
      const shopId = request.shopId!;

      return withShop(shopId, async (sql) => {
        const rules = await sql<{
          id: string; sortOrder: number; fromPage: number; toPage: number | null;
          sides: string; colour: string; pricePerPage: string;
        }[]>`
          SELECT id, sort_order, from_page, to_page, sides, colour, price_per_page
          FROM shop_pricing_rules
          WHERE shop_id = ${shopId}::uuid
          ORDER BY sort_order ASC
        `;

        const settings = await sql<{ key: string; value: string }[]>`
          SELECT key, value FROM shop_settings
          WHERE shop_id = ${shopId}::uuid AND key IN ('price_bw_per_page','price_color_per_page')
        `;
        const settingsMap = Object.fromEntries(settings.map(s => [s.key, s.value]));

        return {
          rules: rules.map(r => ({
            id:           r.id,
            sortOrder:    Number(r.sortOrder),
            fromPage:     Number(r.fromPage),
            toPage:       r.toPage !== null ? Number(r.toPage) : null,
            sides:        r.sides,
            colour:       r.colour,
            pricePerPage: Number(r.pricePerPage),
          })),
          defaultBw:    Number(settingsMap['price_bw_per_page']    ?? 0),
          defaultColor: Number(settingsMap['price_color_per_page'] ?? 0),
        };
      });
    }
  );


  // POST /api/shops/:slug/pricing-rules
  app.post<{
    Params: { slug: string };
    Body: {
      rules: Array<{
        fromPage: number;
        toPage: number | null;
        sides: 'single' | 'double' | 'any';
        colour: 'bw' | 'color' | 'any';
        pricePerPage: number;
      }>;
    };
  }>(
    '/api/shops/:slug/pricing-rules',
    { preHandler: [shopGuard('owner')] },
    async (request) => {
      const shopId = request.shopId!;
      const { rules } = request.body ?? { rules: [] };

      await withShop(shopId, async (sql) => {
        await sql`DELETE FROM shop_pricing_rules WHERE shop_id = ${shopId}::uuid`;
        for (let i = 0; i < rules.length; i++) {
          const r = rules[i]!;
          await sql`
            INSERT INTO shop_pricing_rules
              (shop_id, sort_order, from_page, to_page, sides, colour, price_per_page)
            VALUES (
              ${shopId}::uuid,
              ${i},
              ${r.fromPage},
              ${r.toPage ?? null},
              ${r.sides},
              ${r.colour},
              ${r.pricePerPage}
            )
          `;
        }
      });

      return { ok: true };
    }
  );


  // ── Staff & Invites (owner only) ───────────────────────────────────────────

  // GET /api/shops/:slug/members
  app.get<{ Params: { slug: string } }>(
    '/api/shops/:slug/members',
    { preHandler: [shopGuard('staff')] },
    async (request) => {
      const shopId = request.shopId!;
      const members = await withShop(shopId, async (sql) =>
        sql<{ userId: string; email: string; name: string; role: string; joinedAt: Date }[]>`
          SELECT m.user_id AS "userId", u.email, u.name, m.role, m.created_at AS "joinedAt"
          FROM   shop_members m
          JOIN   users u ON u.id = m.user_id
          WHERE  m.shop_id = ${shopId}::uuid
          ORDER BY m.created_at ASC
        `
      );
      return { members };
    }
  );


  // POST /api/shops/:slug/invites
  app.post<{
    Params: { slug: string };
    Body: { email: string; role?: string };
  }>(
    '/api/shops/:slug/invites',
    { preHandler: [shopGuard('owner')] },
    async (request, reply) => {
      const shopId = request.shopId!;
      const { email, role = 'staff' } = request.body ?? {};
      if (!email?.trim()) return reply.code(400).send({ error: 'email is required' });
      if (!['staff','owner'].includes(role)) return reply.code(400).send({ error: 'role must be staff or owner' });

      await withShop(shopId, async (sql) => {
        const normalizedEmail = email.toLowerCase().trim();
        const [user] = await sql<[{ id: string }?]>`SELECT id FROM users WHERE email = ${normalizedEmail}`;
        if (user) {
          // User exists — add directly as member
          await sql`
            INSERT INTO shop_members (shop_id, user_id, role)
            VALUES (${shopId}::uuid, ${user.id}::uuid, ${role})
            ON CONFLICT (shop_id, user_id) DO UPDATE SET role = EXCLUDED.role
          `;
        } else {
          // User doesn't exist yet — create a pending invite row
          await sql`
            INSERT INTO shop_invites (shop_id, email, role, expires_at)
            VALUES (${shopId}::uuid, ${normalizedEmail}, ${role}, now() + interval '7 days')
            ON CONFLICT (shop_id, email) DO UPDATE SET role = EXCLUDED.role, expires_at = EXCLUDED.expires_at
          `;
        }
      });

      return { ok: true };
    }
  );


  // DELETE /api/shops/:slug/members/:userId
  app.delete<{ Params: { slug: string; userId: string } }>(
    '/api/shops/:slug/members/:userId',
    { preHandler: [shopGuard('owner')] },
    async (request, reply) => {
      const shopId = request.shopId!;
      const [row] = await withShop(shopId, async (sql) =>
        sql<{ userId: string }[]>`
          DELETE FROM shop_members
          WHERE shop_id = ${shopId}::uuid AND user_id = ${request.params.userId}::uuid
          RETURNING user_id
        `
      );
      if (!row) return reply.code(404).send({ error: 'Member not found' });
      return { ok: true };
    }
  );


  // ── Agents (owner only) ────────────────────────────────────────────────────

  // GET /api/shops/:slug/agents
  app.get<{ Params: { slug: string } }>(
    '/api/shops/:slug/agents',
    { preHandler: [shopGuard('owner')] },
    async (request) => {
      const shopId = request.shopId!;
      const agents = await withShop(shopId, async (sql) =>
        sql<{ id: string; name: string; lastSeenAt: Date | null; createdAt: Date }[]>`
          SELECT id, name, last_seen_at, created_at
          FROM agents
          WHERE shop_id = ${shopId}::uuid AND revoked_at IS NULL
          ORDER BY created_at DESC
        `
      );
      return { agents };
    }
  );


  // POST /api/shops/:slug/pairing-codes
  app.post<{ Params: { slug: string } }>(
    '/api/shops/:slug/pairing-codes',
    { preHandler: [shopGuard('owner')] },
    async (request) => {
      const shopId = request.shopId!;
      const code   = randomBytes(4).toString('hex').toUpperCase(); // 8-char hex
      await withShop(shopId, async (sql) => {
        await sql`DELETE FROM agent_pairing_codes WHERE shop_id = ${shopId}::uuid`;
        await sql`
          INSERT INTO agent_pairing_codes (shop_id, code_hash, expires_at)
          VALUES (${shopId}::uuid, ${sha256(code)}, now() + interval '15 minutes')
        `;
      });
      return { code };
    }
  );


  // DELETE /api/shops/:slug/agents/:agentId
  app.delete<{ Params: { slug: string; agentId: string } }>(
    '/api/shops/:slug/agents/:agentId',
    { preHandler: [shopGuard('owner')] },
    async (request, reply) => {
      const shopId = request.shopId!;
      const [row] = await withShop(shopId, async (sql) =>
        sql<{ id: string }[]>`
          UPDATE agents SET revoked_at = now()
          WHERE id = ${request.params.agentId}::uuid AND shop_id = ${shopId}::uuid AND revoked_at IS NULL
          RETURNING id
        `
      );
      if (!row) return reply.code(404).send({ error: 'Agent not found' });
      return { ok: true };
    }
  );

}
