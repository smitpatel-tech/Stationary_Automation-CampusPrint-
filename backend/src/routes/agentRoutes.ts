/**
 * routes/agentRoutes.ts
 *
 * POST /api/agent/heartbeat                   — printer liveness signal
 * POST /api/agent/claim                       — atomic lease-based claim (uses claim_next_order())
 * POST /api/agent/complete                    — mark order READY (409 on double-report)
 * POST /api/agent/fail                        — mark order NEEDS_REVIEW, surface error
 * GET  /api/agent/printers                    — list printers for this agent's shop
 * GET  /api/agent/files/:fileId               — stream a PDF for a claimed order file
 * POST /api/agent/printers/report             — upsert OS-detected printers
 * GET  /api/agent/config                      — full config for all agent-reported printers
 * GET  /api/agent/test-print/pending          — pending test_print_job for one printer
 * POST /api/agent/test-print/:id/claim        — mark test job as printing
 * POST /api/agent/test-print/:id/complete     — mark test job done
 * POST /api/agent/test-print/:id/fail         — mark test job failed
 *
 * POST /api/agent/pair                       — consume one-time pairing code; return agent key once
 *
 * Auth: Authorization: Bearer <agentKey> → agentGuard → sets request.agentShopId
 *       (pairing endpoint uses one-time pairing code — no key or session required)
 */

import type { FastifyInstance } from 'fastify';
import { randomBytes }         from 'node:crypto';
import { withShop }            from '../db.js';
import { agentGuard, sha256 }  from '../middleware.js';
import { sendPushToUser }      from '../push.js';
import { storage }             from '../storage.js';
import { enqueueOrder, rebalancePrinter, writeOrderEvent } from '../queue.js';

const LEASE_SECONDS = 15 * 60; // 15 minutes

export async function agentRoutes(app: FastifyInstance): Promise<void> {

  // POST /api/agent/heartbeat ─────────────────────────────────────────────────
  app.post<{ Body: { printerId: string } }>(
    '/api/agent/heartbeat',
    { preHandler: [agentGuard] },
    async (request, reply) => {
      const { printerId } = request.body;
      const shopId = request.agentShopId!;

      try {
        await withShop(shopId, async (sql) => {
          const [row] = await sql`
            UPDATE printers SET last_heartbeat = now()
            WHERE id = ${printerId}::uuid AND shop_id = ${shopId}::uuid
            RETURNING id
          `;
          if (!row) throw Object.assign(new Error('Printer not found'), { code: 404 });
        });
      } catch (err: any) {
        if (err.code === 404) return reply.code(404).send({ error: 'Printer not found' });
        throw err;
      }

      return { ok: true };
    }
  );

  // POST /api/agent/claim ─────────────────────────────────────────────────────
  // Uses the claim_next_order() PL/pgSQL function (SKIP LOCKED — race-safe).
  app.post<{ Body: { printerId: string } }>(
    '/api/agent/claim',
    { preHandler: [agentGuard] },
    async (request, reply) => {
      const { printerId } = request.body;
      const shopId = request.agentShopId!;

      const result = await withShop(shopId, async (sql) => {
        // Check printer exists and is enabled
        const [printer] = await sql<[{
          id: string; enabled: boolean; osPrinterName: string | null;
        }?]>`
          SELECT id, enabled, os_printer_name FROM printers
          WHERE id = ${printerId}::uuid AND shop_id = ${shopId}::uuid AND archived_at IS NULL
        `;

        if (!printer) return { notFound: true };
        if (!printer.enabled) return { claimed: false, reason: 'Printer is disabled' };
        if (!printer.osPrinterName) return { claimed: false, reason: 'Printer has no OS name configured' };

        // Global pause check
        const [paused] = await sql<[{ value: string }?]>`
          SELECT value FROM shop_settings
          WHERE shop_id = ${shopId}::uuid AND key = 'paused'
        `;
        if (paused?.value === 'true') {
          return { claimed: false, reason: 'System is paused by manager' };
        }

        // Atomic claim using the SECURITY INVOKER PL/pgSQL function.
        // claim_next_order() uses FOR UPDATE SKIP LOCKED — concurrent claims are safe.
        const [claimed] = await sql<[{
          id: string; token: string; studentId: string;
          requiresColor: boolean; requiresDuplex: boolean;
        }?]>`
          SELECT * FROM claim_next_order(${printerId}::uuid, ${LEASE_SECONDS})
        `;

        if (!claimed) return { claimed: false };

        // Fetch files (exclude storage keys — agent downloads via GET /files)
        const files = await sql<{
          id: string; orderId: string; filename: string; type: string;
          pageCount: number; color: string; duplex: string; orientation: string; copies: number;
        }[]>`
          SELECT id, order_id, filename, type, page_count,
                 color, duplex, orientation, copies
          FROM   order_files
          WHERE  order_id = ${claimed.id}::uuid
        `;

        // Fetch user name + phone for the agent display
        const [userRow] = await sql<[{ name: string; phone: string | null }]>`
          SELECT name, phone FROM users WHERE id = ${claimed.studentId}::uuid
        `;

        return {
          claimed: true,
          order: {
            ...claimed,
            status: 'PRINTING',
            student: userRow,
          },
          files,
        };
      });

      if ((result as { notFound?: boolean }).notFound) {
        return reply.code(404).send({ error: 'Printer not found' });
      }

      return result;
    }
  );

  // POST /api/agent/complete ──────────────────────────────────────────────────
  app.post<{ Body: { printerId: string; orderId: string } }>(
    '/api/agent/complete',
    { preHandler: [agentGuard] },
    async (request, reply) => {
      const { printerId, orderId } = request.body;
      const shopId = request.agentShopId!;

      const order = await withShop(shopId, async (sql) => {
        const [row] = await sql<[{ id: string; studentId: string; token: string }?]>`
          UPDATE orders
          SET    status = 'READY', lease_expires_at = NULL, ready_at = now()
          WHERE  id = ${orderId}::uuid
            AND  claimed_by_printer_id = ${printerId}::uuid
            AND  status = 'PRINTING'
          RETURNING id, student_id, token
        `;
        return row;
      });

      if (!order) {
        return reply.code(409).send({ error: 'Order not found or not currently claimed by this printer' });
      }

      // Write audit event + send push (both fire-and-forget)
      withShop(shopId, async (sql) => {
        await writeOrderEvent(sql, {
          orderId, shopId,
          actorType: 'agent',
          actorId:   null,
          event:     'status:READY',
          detail:    { printer_id: printerId },
        });
        await sendPushToUser(sql, order.studentId, {
          title:   '🖨️ Prints ready!',
          body:    `Your order ${order.token} is at the counter.`,
          tag:     `order-${orderId}`,
          orderId: orderId,
        });
      }).catch(() => { /* non-critical */ });

      return { ok: true, orderId };
    }
  );

  // POST /api/agent/fail ──────────────────────────────────────────────────────
  app.post<{ Body: { printerId: string; orderId: string; error: string } }>(
    '/api/agent/fail',
    { preHandler: [agentGuard] },
    async (request) => {
      const { printerId, orderId, error } = request.body;
      const shopId = request.agentShopId!;

      await withShop(shopId, async (sql) => {
        // 1. Move order to NEEDS_REVIEW (increment attempts) — no-op if already transitioned.
        const [updated] = await sql<[{ id: string; attempts: number; shopId: string }?]>`
          UPDATE orders
          SET    status = 'NEEDS_REVIEW',
                 lease_expires_at = NULL,
                 claimed_by_printer_id = NULL,
                 attempts = attempts + 1
          WHERE  id = ${orderId}::uuid
            AND  claimed_by_printer_id = ${printerId}::uuid
            AND  status = 'PRINTING'
          RETURNING id, attempts, shop_id
        `;
        if (!updated) return; // already transitioned — no-op

        // 2. Disable the printer that failed and record the error.
        await sql`
          UPDATE printers
          SET enabled = false, last_error = ${error}
          WHERE id = ${printerId}::uuid
        `;

        // 3. Write audit event for NEEDS_REVIEW.
        await writeOrderEvent(sql, {
          orderId, shopId,
          actorType: 'agent',
          actorId:   null,
          event:     'status:NEEDS_REVIEW',
          detail:    { printer_id: printerId, error, attempts: updated.attempts },
        });

        // 4. Re-enqueue if under attempt limit (tries a different printer).
        //    attempts was already incremented above. Spec: re-enqueue if attempts < 2.
        if (updated.attempts < 2) {
          await enqueueOrder(sql, orderId, {
            actorType:           'system',
            allowedFromStatuses: ['NEEDS_REVIEW'],
          });
        }

        // 5. Rebalance: re-assign this printer's other QUEUED orders to another printer.
        await rebalancePrinter(sql, printerId, shopId);
      });

      console.error(`[agent:fail] Printer ${printerId} failed on order ${orderId}: ${error}`);
      return { ok: true };
    }
  );

  // GET /api/agent/printers ───────────────────────────────────────────────────
  app.get(
    '/api/agent/printers',
    { preHandler: [agentGuard] },
    async (request) => {
      const shopId = request.agentShopId!;
      const printers = await withShop(shopId, async (sql) =>
        sql`SELECT * FROM printers WHERE shop_id = ${shopId}::uuid AND enabled = true AND archived_at IS NULL`
      );
      return { printers };
    }
  );

  // GET /api/agent/files/:fileId ───────────────────────────────────────────────
  // Streams the converted PDF for a single order_files row.
  // Security:
  //   - pdf_key is resolved ONLY via DB lookup — never derived from the URL param.
  //   - Only files whose order is PRINTING are served.
  //   - Agent's shop scope is enforced via RLS (withShop context).
  app.get<{ Params: { fileId: string } }>(
    '/api/agent/files/:fileId',
    { preHandler: [agentGuard] },
    async (request, reply) => {
      const { fileId } = request.params;
      const shopId = request.agentShopId!;

      const [row] = await withShop(shopId, async (sql) =>
        sql<[{ pdfKey: string; status: string }?]>`
          SELECT f.pdf_key, o.status
          FROM   order_files f
          JOIN   orders o ON o.id = f.order_id
          WHERE  f.id = ${fileId}::uuid AND f.shop_id = ${shopId}::uuid
        `
      );

      if (!row) {
        return reply.code(404).send({ error: 'File not found' });
      }

      if (row.status !== 'PRINTING') {
        return reply.code(403).send({ error: 'Order is not in a printable state' });
      }

      if (!(await storage.exists(row.pdfKey))) {
        return reply.code(404).send({ error: 'PDF file missing on server — contact support' });
      }

      const stream = await storage.stream(row.pdfKey);
      reply.header('Content-Type', 'application/pdf');
      reply.header('Cache-Control', 'no-store');
      return reply.send(stream);
    }
  );

  // ── Printer sync ────────────────────────────────────────────────────────────

  // POST /api/agent/printers/report ───────────────────────────────────────────
  app.post<{ Body: { printers: { os_printer_name: string; is_online?: boolean }[] } }>(
    '/api/agent/printers/report',
    { preHandler: [agentGuard] },
    async (request) => {
      const { printers } = request.body ?? {};
      const shopId = request.agentShopId!;
      if (!Array.isArray(printers)) return { ok: true, inserted: 0, updated: 0 };

      let inserted = 0, updated = 0;

      for (const { os_printer_name, is_online } of printers) {
        const name = os_printer_name?.trim();
        if (!name) continue;

        await withShop(shopId, async (sql) => {
          const [existing] = await sql<[{ id: string }?]>`
            SELECT id FROM printers
            WHERE shop_id = ${shopId}::uuid AND os_printer_name = ${name}
          `;

          if (existing) {
            await sql`
              UPDATE printers
              SET agent_reported = true, last_reported_at = now(),
                  last_heartbeat = now()
              WHERE id = ${existing.id}::uuid AND shop_id = ${shopId}::uuid
            `;
            updated++;
          } else {
            // New OS printer — safe defaults: disabled, needs owner setup.
            await sql`
              INSERT INTO printers
                (shop_id, name, display_name, supports_color, supports_duplex,
                 os_printer_name, enabled, agent_reported, owner_configured,
                 last_reported_at)
              VALUES (
                ${shopId}::uuid, ${name}, ${name}, false, false,
                ${name}, false, true, false, now()
              )
              ON CONFLICT (shop_id, name) DO NOTHING
            `;
            inserted++;
          }
        });
      }

      return { ok: true, inserted, updated };
    }
  );

  // GET /api/agent/config ─────────────────────────────────────────────────────
  app.get(
    '/api/agent/config',
    { preHandler: [agentGuard] },
    async (request) => {
      const shopId = request.agentShopId!;
      const printers = await withShop(shopId, async (sql) =>
        sql`
          SELECT
            id              AS printer_id,
            os_printer_name,
            display_name,
            supports_color,
            supports_duplex,
            enabled,
            owner_configured,
            CASE WHEN agent_reported AND NOT owner_configured THEN 'needs_setup' ELSE 'configured' END AS status
          FROM printers
          WHERE shop_id = ${shopId}::uuid AND agent_reported = true
          ORDER BY created_at ASC
        `
      );
      return { printers };
    }
  );

  // ── Test print jobs ─────────────────────────────────────────────────────────

  // GET /api/agent/test-print/pending?printer_id=<id>
  app.get<{ Querystring: { printer_id: string } }>(
    '/api/agent/test-print/pending',
    { preHandler: [agentGuard] },
    async (request) => {
      const { printer_id } = request.query;
      const shopId = request.agentShopId!;
      if (!printer_id) return { job: null };

      const [job] = await withShop(shopId, async (sql) =>
        sql`
          SELECT * FROM test_print_jobs
          WHERE printer_id = ${printer_id}::uuid
            AND shop_id    = ${shopId}::uuid
            AND status     = 'pending'
          ORDER BY created_at ASC LIMIT 1
        `
      );

      return { job: job ?? null };
    }
  );

  // POST /api/agent/test-print/:id/claim
  app.post<{ Params: { id: string } }>(
    '/api/agent/test-print/:id/claim',
    { preHandler: [agentGuard] },
    async (request, reply) => {
      const shopId = request.agentShopId!;
      const [row] = await withShop(shopId, async (sql) =>
        sql`
          UPDATE test_print_jobs SET status = 'printing'
          WHERE id = ${request.params.id}::uuid AND shop_id = ${shopId}::uuid AND status = 'pending'
          RETURNING id
        `
      );
      if (!row) return reply.code(409).send({ error: 'Already claimed or not found' });
      return { ok: true };
    }
  );

  // POST /api/agent/test-print/:id/complete
  app.post<{ Params: { id: string } }>(
    '/api/agent/test-print/:id/complete',
    { preHandler: [agentGuard] },
    async (request, reply) => {
      const shopId = request.agentShopId!;
      const [row] = await withShop(shopId, async (sql) =>
        sql`
          UPDATE test_print_jobs SET status = 'done', completed_at = now()
          WHERE id = ${request.params.id}::uuid AND shop_id = ${shopId}::uuid
          RETURNING id
        `
      );
      if (!row) return reply.code(404).send({ error: 'Job not found' });
      return { ok: true };
    }
  );

  // POST /api/agent/test-print/:id/fail
  app.post<{ Params: { id: string }; Body: { error?: string } }>(
    '/api/agent/test-print/:id/fail',
    { preHandler: [agentGuard] },
    async (request, reply) => {
      const shopId  = request.agentShopId!;
      const errMsg  = request.body?.error ?? 'Unknown error';
      const [row] = await withShop(shopId, async (sql) =>
        sql`
          UPDATE test_print_jobs SET status = 'failed', error = ${errMsg}, completed_at = now()
          WHERE id = ${request.params.id}::uuid AND shop_id = ${shopId}::uuid
          RETURNING id
        `
      );
      if (!row) return reply.code(404).send({ error: 'Job not found' });
      return { ok: true };
    }
  );

  // ── Pairing ───────────────────────────────────────────────────────────────
  //
  // POST /api/agent/pair
  //   Body: { code: string; name?: string }
  //   Auth: none (pairing code IS the auth).
  //   Flow:
  //     1. Validate the 8-char pairing code against agent_pairing_codes.
  //        auth_consume_pairing_code() checks hash, used_at IS NULL, expiry.
  //     2. Generate a long random agent key (32 bytes hex).
  //     3. Insert an agents row with key_hash = sha256(rawKey).
  //     4. Return { agentId, key } — key is returned ONCE and never stored plain.
  //
  //   Pairing codes are created by the owner in the manager dashboard (Stage 5).
  app.post<{ Body: { code: string; name?: string } }>(
    '/api/agent/pair',
    async (request, reply) => {
      const { code, name } = request.body ?? {};
      if (!code?.trim()) return reply.code(400).send({ error: 'code is required' });

      const codeHash = sha256(code.trim().toUpperCase());

      // auth_consume_pairing_code() is SECURITY DEFINER — marks used_at, returns shop_id.
      const { appPool } = await import('../db.js');
      const [consumed] = await appPool<{ authConsumePairingCode: string }[]>`
        SELECT auth_consume_pairing_code(${codeHash})
      `;

      const shopId = consumed?.authConsumePairingCode;
      if (!shopId) {
        return reply.code(400).send({ error: 'Invalid, expired, or already-used pairing code' });
      }

      // Generate a long random agent key — returned once, never stored plain.
      const rawKey  = randomBytes(40).toString('hex'); // 80 hex chars
      const keyHash = sha256(rawKey);

      const [agent] = await withShop(shopId, async (sql) => {
        // Enforce strictly 1 active agent per shop: revoke any existing active agents
        await sql`
          UPDATE agents
          SET    revoked_at = now()
          WHERE  shop_id = ${shopId}::uuid
            AND  revoked_at IS NULL
        `;

        return sql<{ id: string }[]>`
          INSERT INTO agents (shop_id, name, key_hash)
          VALUES (${shopId}::uuid, ${name?.trim() ?? null}, ${keyHash})
          RETURNING id
        `;
      });

      return reply.code(201).send({
        agentId:  agent.id,
        shopId,
        key:      rawKey,   // ← shown ONCE; store in Electron safeStorage
        message:  'Store this key securely — it will not be shown again.',
      });
    }
  );

  // POST /api/agent/pairing-codes  (owner creates a one-time code for their shop)
  // Auth: sessionGuard — verified in managerRoutes (owner only).
  // This is registered here to keep all agent-related logic in one file.
  // The actual route is registered in managerRoutes as /api/shops/:slug/pairing-codes.
}
