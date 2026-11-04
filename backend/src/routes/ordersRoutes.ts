/**
 * routes/ordersRoutes.ts
 *
 * POST   /api/orders                          — create DRAFT order (student)
 * POST   /api/orders/:orderId/files           — upload files (multipart, student)
 * PUT    /api/orders/:orderId/files/:fileId   — set per-file options (student)
 * GET    /api/orders/:orderId/quote           — price + wait + available printers
 * POST   /api/orders/:orderId/pay             — initiate payment (direct_upi/gateway/pay_on_desk)
 * GET    /api/orders/:orderId                 — status polling (auto-checks Razorpay every 5s)
 * GET    /api/orders                          — my orders list
 *
 * Removed:
 *   mock payment provider (returns 400 if shop has no Razorpay keys)
 *   DEMO_PIN / demoPinGuard
 */

import type { FastifyInstance }          from 'fastify';
import type postgres                     from 'postgres';
import { withUser, withShop, appPool }   from '../db.js';
import { sessionGuard }                  from '../middleware.js';
import { processUpload }                 from '../filePipeline.js';
import { calculatePrice, estimateWait }  from '../pricing.js';
import { generateToken }                 from '../tokens.js';
import { loadShopSecrets, createPaymentLink, fetchLinkStatus } from '../gateway.js';
import { config }                        from '../config.js';
import { enqueueOrder }                  from '../queue.js';

const MAX_FILE_SIZE       = 20 * 1024 * 1024; // 20 MB
const MAX_PAGES_PER_ORDER = 200;

// ── Helpers ───────────────────────────────────────────────────────────────────

/** Recompute order-level color/duplex flags from its files (within a transaction). */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function syncOrderFlags(sql: any, orderId: string): Promise<void> {
  await sql`
    UPDATE orders
    SET requires_color  = EXISTS (SELECT 1 FROM order_files WHERE order_id = ${orderId} AND color  = 'color'),
        requires_duplex = EXISTS (SELECT 1 FROM order_files WHERE order_id = ${orderId} AND duplex = 'double')
    WHERE id = ${orderId}
  `;
}

export async function ordersRoutes(app: FastifyInstance): Promise<void> {

  // POST /api/orders ──────────────────────────────────────────────────────────
  // The student supplies a shop slug so we know which shop this order belongs to.
  app.post<{ Body: { shopSlug: string } }>(
    '/api/orders',
    { preHandler: [sessionGuard] },
    async (request, reply) => {
      const user = request.user!;
      const { shopSlug } = request.body ?? {};
      if (!shopSlug) return reply.code(400).send({ error: 'shopSlug is required' });

      // Resolve shop — match by slug or 5-digit code.
      const identifier = shopSlug.trim();
      const [shop] = await appPool<[{ id: string }?]>`
        SELECT id FROM shops
        WHERE (lower(slug) = lower(${identifier}) OR code = ${identifier})
          AND status = 'active'
      `;
      if (!shop) return reply.code(404).send({ error: 'Shop not found' });

      const order = await withUser(user.id, async (sql) => {
        const [row] = await sql<[{ id: string; status: string; createdAt: Date }]>`
          INSERT INTO orders (shop_id, student_id, status)
          VALUES (${shop.id}::uuid, ${user.id}::uuid, 'DRAFT')
          RETURNING id, status, created_at
        `;

        // Auto-backfill user's default_shop_id if not yet set
        await sql`
          UPDATE users
          SET default_shop_id = ${shop.id}::uuid
          WHERE id = ${user.id}::uuid AND default_shop_id IS NULL
        `;

        return row;
      });

      return { order };
    }
  );

  // POST /api/orders/:orderId/files ───────────────────────────────────────────
  app.post<{ Params: { orderId: string } }>(
    '/api/orders/:orderId/files',
    { preHandler: [sessionGuard] },
    async (request, reply) => {
      const { orderId } = request.params;
      const user = request.user!;

      // Resolve order ownership (student context — RLS enforces student_id match)
      const [order] = await withUser(user.id, async (sql) =>
        sql<[{ id: string; shopId: string; status: string }?]>`
          SELECT id, shop_id, status FROM orders
          WHERE  id = ${orderId}::uuid AND student_id = ${user.id}::uuid
        `
      );

      if (!order) return reply.code(404).send({ error: 'Order not found' });
      if (!['DRAFT', 'AWAITING_PAYMENT'].includes(order.status)) {
        return reply.code(400).send({ error: 'Order cannot be modified in its current status' });
      }

      const uploadedFiles: unknown[] = [];

      const parts = (request as unknown as {
        files(opts?: object): AsyncIterable<{
          filename: string;
          toBuffer(): Promise<Buffer>;
        }>;
      }).files({ limits: { fileSize: MAX_FILE_SIZE } });

      for await (const part of parts) {
        const bytes = await part.toBuffer();
        if (bytes.length === 0) continue;
        if (bytes.length > MAX_FILE_SIZE) {
          return reply.code(400).send({ error: `File "${part.filename}" exceeds the 20 MB limit` });
        }

        let saved;
        try {
          saved = await processUpload(order.shopId, orderId, crypto.randomUUID(), part.filename, bytes);
        } catch (err: unknown) {
          const msg = err instanceof Error ? err.message : 'File processing failed';
          return reply.code(400).send({ error: msg });
        }

        const fileId = crypto.randomUUID();
        const fileRow = await withUser(user.id, async (sql) => {
          const [row] = await sql<[{
            id: string; orderId: string; filename: string; type: string;
            pageCount: number; color: string; duplex: string; orientation: string; copies: number;
          }]>`
            INSERT INTO order_files
              (id, shop_id, order_id, filename, type, page_count, color, duplex, orientation, copies,
               storage_key, pdf_key, size_bytes)
            VALUES (
              ${fileId}::uuid, ${order.shopId}::uuid, ${orderId}::uuid,
              ${saved.filename}, ${saved.fileType}, ${saved.pageCount},
              'bw', 'single', 'portrait', 1,
              ${saved.storageKey}, ${saved.pdfKey}, ${saved.sizeBytes}
            )
            RETURNING id, order_id, filename, type, page_count, color, duplex, orientation, copies
          `;
          await syncOrderFlags(sql, orderId);
          return row;
        });

        uploadedFiles.push(fileRow);
      }

      if (uploadedFiles.length === 0) {
        return reply.code(400).send({ error: 'No valid files were received' });
      }

      return { files: uploadedFiles };
    }
  );

  // PUT /api/orders/:orderId/files/:fileId ────────────────────────────────────
  app.put<{
    Params: { orderId: string; fileId: string };
    Body: {
      color?:       'bw' | 'color';
      duplex?:      'single' | 'double';
      orientation?: 'portrait' | 'landscape';
      copies?:      number;
    };
  }>(
    '/api/orders/:orderId/files/:fileId',
    { preHandler: [sessionGuard] },
    async (request, reply) => {
      const { orderId, fileId } = request.params;
      const user = request.user!;

      const [order] = await withUser(user.id, async (sql) =>
        sql<[{ id: string; status: string }?]>`
          SELECT id, status FROM orders
          WHERE id = ${orderId}::uuid AND student_id = ${user.id}::uuid
        `
      );

      if (!order) return reply.code(404).send({ error: 'Order not found' });
      if (!['DRAFT', 'AWAITING_PAYMENT'].includes(order.status)) {
        return reply.code(400).send({ error: 'Cannot modify files in this order status' });
      }

      const { color, duplex, orientation, copies } = request.body ?? {};

      const updatedFile = await withUser(user.id, async (sql) => {
        const updates: Record<string, unknown> = {};
        if (color       !== undefined) updates['color']       = color;
        if (duplex      !== undefined) updates['duplex']      = duplex;
        if (orientation !== undefined) updates['orientation'] = orientation;
        if (copies      !== undefined) updates['copies']      = Math.max(1, Math.min(99, copies));

        if (Object.keys(updates).length === 0) return null;

        // Build parameterised SET clause
        const keys = Object.keys(updates);
        const vals = Object.values(updates);

        // Use sql.unsafe carefully: only column names (from a whitelist) are interpolated.
        const allowed = ['color', 'duplex', 'orientation', 'copies'];
        for (const k of keys) if (!allowed.includes(k)) throw new Error(`Unexpected field: ${k}`);

        const setClauses = keys.map((k, i) => `${k} = $${i + 1}`).join(', ');
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const [row] = await sql.unsafe(
          `UPDATE order_files SET ${setClauses} WHERE id = $${keys.length + 1}::uuid AND order_id = $${keys.length + 2}::uuid RETURNING *`,
          [...vals, fileId, orderId] as any[]
        );

        await syncOrderFlags(sql, orderId);
        return row;
      });

      if (!updatedFile) return reply.code(400).send({ error: 'No fields to update' });

      const [file] = await withUser(user.id, async (sql) =>
        sql`SELECT * FROM order_files WHERE id = ${fileId}::uuid AND order_id = ${orderId}::uuid`
      );
      if (!file) return reply.code(404).send({ error: 'File not found' });

      return { file };
    }
  );

  // GET /api/orders/:orderId/quote ────────────────────────────────────────────
  app.get<{ Params: { orderId: string } }>(
    '/api/orders/:orderId/quote',
    { preHandler: [sessionGuard] },
    async (request, reply) => {
      const { orderId } = request.params;
      const user = request.user!;

      const result = await withUser(user.id, async (sql) => {
        const [order] = await sql<[{
          id: string; shopId: string; status: string;
          requiresColor: boolean; requiresDuplex: boolean;
        }?]>`
          SELECT id, shop_id, status, requires_color, requires_duplex
          FROM   orders
          WHERE  id = ${orderId}::uuid AND student_id = ${user.id}::uuid
        `;

        if (!order) return null;

        const files = await sql<{ pageCount: number; copies: number }[]>`
          SELECT page_count, copies FROM order_files WHERE order_id = ${orderId}::uuid
        `;
        if (files.length === 0) return { error: 'Upload at least one file before getting a quote' };

        const totalPages = files.reduce((s, f) => s + f.pageCount * f.copies, 0);
        if (totalPages > MAX_PAGES_PER_ORDER) {
          return { error: `Total pages (${totalPages}) exceeds the maximum of ${MAX_PAGES_PER_ORDER} per order` };
        }

        const pricing     = await calculatePrice(sql, orderId, order.shopId);
        const waitMinutes = await estimateWait(sql, orderId);

        // Persist computed price on the order
        await sql`
          UPDATE orders SET price = ${pricing.totalPrice}, wait_estimate_min = ${waitMinutes}
          WHERE id = ${orderId}::uuid
        `;

        // Which printers can currently handle this order?
        const canHandle = await sql<{ displayName: string }[]>`
          SELECT display_name FROM printers
          WHERE  shop_id  = ${order.shopId}::uuid
            AND  enabled  = true
            AND  archived_at IS NULL
            AND  (${order.requiresColor}  = false OR supports_color  = true)
            AND  (${order.requiresDuplex} = false OR supports_duplex = true)
        `;

        return {
          orderId,
          pricing,
          waitMinutes,
          availablePrinters: canHandle.map(p => p.displayName),
          requiresColor:     order.requiresColor,
          requiresDuplex:    order.requiresDuplex,
        };
      });

      if (!result) return reply.code(404).send({ error: 'Order not found' });
      if ('error' in result) return reply.code(400).send({ error: result.error });
      return result;
    }
  );

  // POST /api/orders/:orderId/pay ─────────────────────────────────────────────
  app.post<{
    Params: { orderId: string };
    Body:   { provider?: 'direct_upi' | 'gateway' | 'pay_on_desk' };
  }>(
    '/api/orders/:orderId/pay',
    { preHandler: [sessionGuard] },
    async (request, reply) => {
      const { orderId }  = request.params;
      const provider     = request.body?.provider ?? 'pay_on_desk';
      const user         = request.user!;

      const order = await withUser(user.id, async (sql) => {
        const [row] = await sql<[{
          id: string; shopId: string; studentId: string; status: string; price: number;
        }?]>`
          SELECT id, shop_id, student_id, status, price
          FROM   orders
          WHERE  id = ${orderId}::uuid AND student_id = ${user.id}::uuid
        `;
        return row;
      });

      if (!order) return reply.code(404).send({ error: 'Order not found' });
      if (!['DRAFT', 'AWAITING_PAYMENT'].includes(order.status)) {
        return reply.code(400).send({ error: 'This order has already been paid or cancelled' });
      }

      const fileCount = await withUser(user.id, async (sql) => {
        const [r] = await sql<[{ c: number }]>`
          SELECT COUNT(*) AS c FROM order_files WHERE order_id = ${orderId}::uuid
        `;
        return r.c;
      });

      if (fileCount === 0) {
        return reply.code(400).send({ error: 'Cannot pay for an order with no files' });
      }

      // Price is computed in the quote step; re-read from DB.
      const pricing = await withUser(user.id, async (sql) =>
        calculatePrice(sql, orderId, order.shopId)
      );

      // Token is unique per shop per day — generated inside a withShop context
      // (server-trusted transition from student context to shop context).
      const token = await withShop(order.shopId, async (sql) =>
        generateToken(sql, order.shopId)
      );

      const today = new Date(); today.setHours(0, 0, 0, 0);

      // ── GATEWAY (Razorpay) ─────────────────────────────────────────────────
      if (provider === 'gateway') {
        let secrets;
        try {
          secrets = await withShop(order.shopId, async (sql) =>
            loadShopSecrets(sql, order.shopId)
          );
        } catch (err: unknown) {
          return reply.code(400).send({ error: (err as Error).message });
        }

        if (!secrets) {
          return reply.code(400).send({ error: 'This shop has no Razorpay keys configured. Please add them in Settings.' });
        }

        // Fetch user details for the payment link customer field
        const [userRow] = await appPool<[{ name: string; email: string; phone: string | null }]>`
          SELECT name, email, phone FROM users WHERE id = ${user.id}::uuid
        `;

        try {
          const link = await createPaymentLink(secrets, {
            amountRupees: pricing.totalPrice,
            token,
            orderId,
            customerName: userRow.name,
            email:        userRow.email,
            phone:        userRow.phone,
            callbackUrl:  `${config.frontendUrl}/status/${orderId}`,
          });

          // Transition: DRAFT → AWAITING_PAYMENT (server-trusted)
          await withShop(order.shopId, async (sql) => {
            await sql`
              UPDATE orders
              SET status = 'AWAITING_PAYMENT', token = ${token},
                  token_date = ${today}, payment_provider = 'gateway', price = ${pricing.totalPrice}
              WHERE id = ${orderId}::uuid
            `;
            await sql`
              INSERT INTO payments (shop_id, order_id, provider, status, amount,
                                    gateway_payment_link_id, gateway_url)
              VALUES (${order.shopId}::uuid, ${orderId}::uuid, 'gateway', 'pending',
                      ${pricing.totalPrice}, ${link.id}, ${link.shortUrl})
            `;
          });

          return {
            status: 'AWAITING_PAYMENT',
            token,
            price:      pricing.totalPrice,
            gatewayUrl: link.shortUrl,
          };
        } catch (err: unknown) {
          return reply.code(502).send({ error: `Payment gateway error: ${(err as Error).message}` });
        }
      }

      // ── DIRECT UPI / PAY ON DESK ───────────────────────────────────────────
      await withShop(order.shopId, async (sql) => {
        await sql`
          UPDATE orders
          SET status = 'PAYMENT_PENDING', token = ${token},
              token_date = ${today}, payment_provider = ${provider}, price = ${pricing.totalPrice}
          WHERE id = ${orderId}::uuid
        `;
        await sql`
          INSERT INTO payments (shop_id, order_id, provider, status, amount)
          VALUES (${order.shopId}::uuid, ${orderId}::uuid, ${provider}, 'pending', ${pricing.totalPrice})
        `;
      });

      return { status: 'PAYMENT_PENDING', token, price: pricing.totalPrice };
    }
  );

  // GET /api/orders/:orderId ──────────────────────────────────────────────────
  app.get<{ Params: { orderId: string } }>(
    '/api/orders/:orderId',
    { preHandler: [sessionGuard] },
    async (request, reply) => {
      const { orderId } = request.params;
      const user        = request.user!;

      // Load order in student context (RLS: student_id = app.user_id)
      let orderData = await withUser(user.id, async (sql) => {
        const [order] = await sql<[{
          id: string; shopId: string; token: string | null; status: string;
          price: number; waitEstimateMin: number; paymentProvider: string | null;
          requiresColor: boolean; requiresDuplex: boolean;
          claimedByPrinterId: string | null; leaseExpiresAt: Date | null;
          createdAt: Date;
          printerDisplayName: string | null;
        }?]>`
          SELECT o.*, p.display_name AS printer_display_name
          FROM   orders o
          LEFT JOIN printers p ON p.id = o.claimed_by_printer_id
          WHERE  o.id = ${orderId}::uuid AND o.student_id = ${user.id}::uuid
        `;
        return order ?? null;
      });

      if (!orderData) return reply.code(404).send({ error: 'Order not found' });

      // ── Auto-check Razorpay for AWAITING_PAYMENT gateway orders ───────────
      if (orderData.status === 'AWAITING_PAYMENT' && orderData.paymentProvider === 'gateway') {
        const [latestPay] = await withUser(user.id, async (sql) =>
          sql<[{
            id: string;
            gatewayPaymentLinkId: string | null;
            lastGatewayCheckAt:   Date | null;
          }?]>`
            SELECT id, gateway_payment_link_id, last_gateway_check_at
            FROM   payments
            WHERE  order_id = ${orderId}::uuid AND provider = 'gateway'
            ORDER BY created_at DESC LIMIT 1
          `
        );

        if (latestPay?.gatewayPaymentLinkId) {
          const lastCheck = latestPay.lastGatewayCheckAt?.getTime() ?? 0;
          const now       = Date.now();

          if (now - lastCheck > 5_000) {
            // Update throttle timestamp immediately
            await withShop(orderData.shopId, async (sql) => {
              await sql`UPDATE payments SET last_gateway_check_at = now() WHERE id = ${latestPay.id}::uuid`;
            });

            try {
              let secrets;
              try {
                secrets = await withShop(orderData.shopId, async (sql) =>
                  loadShopSecrets(sql, orderData!.shopId)
                );
              } catch { secrets = null; }

              if (secrets) {
                const rzStatus = await fetchLinkStatus(secrets, latestPay.gatewayPaymentLinkId);
                if (rzStatus === 'paid') {
                  // Server-trusted transition: AWAITING_PAYMENT → QUEUED
                  await withShop(orderData.shopId, async (sql) => {
                    await sql`UPDATE payments SET status = 'paid' WHERE id = ${latestPay.id}::uuid`;
                    await enqueueOrder(sql, orderId, {
                      actorType:           'gateway',
                      allowedFromStatuses: ['AWAITING_PAYMENT'],
                    });
                  });
                } else if (rzStatus === 'expired') {
                  await withShop(orderData.shopId, async (sql) => {
                    await sql`UPDATE orders SET status = 'CANCELLED' WHERE id = ${orderId}::uuid`;
                  });
                }
                // Re-read updated order
                orderData = await withUser(user.id, async (sql) => {
                  const rows = await sql`
                    SELECT o.*, p.display_name AS printer_display_name
                    FROM   orders o
                    LEFT JOIN printers p ON p.id = o.claimed_by_printer_id
                    WHERE  o.id = ${orderId}::uuid AND o.student_id = ${user.id}::uuid
                  `;
                  return (rows[0] ?? null) as typeof orderData;
                });
              }
            } catch { /* Razorpay transient error — keep current status */ }
          }
        }
      }

      // Fetch files
      const files = await withUser(user.id, async (sql) =>
        sql`
          SELECT id, order_id, filename, type, page_count, color, duplex, orientation, copies
          FROM   order_files
          WHERE  order_id = ${orderId}::uuid
        `
      );

      // Queue position (1-based)
      let queuePosition = 0;
      if (orderData?.status === 'QUEUED') {
        const [pos] = await withUser(user.id, async (sql) =>
          sql<[{ c: number }]>`
            SELECT COUNT(*) AS c FROM orders
            WHERE status = 'QUEUED' AND shop_id = ${orderData!.shopId}::uuid
              AND created_at < ${orderData!.createdAt} AND id != ${orderId}::uuid
          `
        );
        queuePosition = (pos?.c ?? 0) + 1;
      }

      // Include gateway URL for AWAITING_PAYMENT orders
      let gatewayUrl: string | null = null;
      if (orderData?.status === 'AWAITING_PAYMENT') {
        const [gwRow] = await withUser(user.id, async (sql) =>
          sql<[{ gatewayUrl: string | null }?]>`
            SELECT gateway_url FROM payments
            WHERE  order_id = ${orderId}::uuid AND provider = 'gateway'
            ORDER BY created_at DESC LIMIT 1
          `
        );
        gatewayUrl = gwRow?.gatewayUrl ?? null;
      }

      return {
        order: { ...orderData, queuePosition, gateway_url: gatewayUrl },
        files,
      };
    }
  );

  // GET /api/orders ───────────────────────────────────────────────────────────
  app.get(
    '/api/orders',
    { preHandler: [sessionGuard] },
    async (request) => {
      const user = request.user!;

      const orders = await withUser(user.id, async (sql) =>
        sql`
          SELECT o.*, p.display_name AS printer_display_name
          FROM   orders o
          LEFT JOIN printers p ON p.id = o.claimed_by_printer_id
          WHERE  o.student_id = ${user.id}::uuid
          ORDER BY o.created_at DESC
          LIMIT 20
        `
      );

      return { orders };
    }
  );
}
