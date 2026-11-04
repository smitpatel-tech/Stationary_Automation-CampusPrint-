/**
 * routes/adminRoutes.ts
 *
 * Super-admin only routes (gated by SUPER_ADMIN_EMAILS config).
 * Uses workerPool (cp_worker, BYPASSRLS) — cross-shop operations.
 *
 * GET  /api/admin/shops              — list all shops (all statuses)
 * POST /api/admin/shops              — create a new shop (owner is the calling user)
 * POST /api/admin/shops/:id/suspend  — suspend a shop
 * POST /api/admin/shops/:id/activate — re-activate a shop
 *
 * Auth: sessionGuard + super-admin email check.
 * The super-admin set is defined by SUPER_ADMIN_EMAILS env var (comma-separated).
 */

import type { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import { workerPool } from '../db.js';
import { sessionGuard } from '../middleware.js';
import { config }       from '../config.js';

// ── Super-admin guard ─────────────────────────────────────────────────────────

async function adminGuard(
  request: FastifyRequest,
  reply:   FastifyReply,
): Promise<void> {
  await sessionGuard(request, reply);
  if (reply.sent) return;

  const user = request.user!;
  if (!config.superAdminEmailSet.has(user.email.toLowerCase())) {
    await reply.code(403).send({ error: 'Super-admin access required' });
  }
}

// ── Route registration ────────────────────────────────────────────────────────

export async function adminRoutes(app: FastifyInstance): Promise<void> {

  // GET /api/admin/shops ──────────────────────────────────────────────────────
  app.get(
    '/api/admin/shops',
    { preHandler: [adminGuard] },
    async () => {
      const shops = await workerPool<{
        id: string; slug: string; code: string; name: string; status: string;
        maxDevices: number; activeDevices: number; createdAt: Date;
      }[]>`
        SELECT s.id, s.slug, s.code, s.name, s.status, s.max_devices AS "maxDevices", s.created_at,
               COUNT(sms.id)::int AS "activeDevices"
        FROM   shops s
        LEFT JOIN (
          shop_manager_sessions sms
          JOIN sessions sess ON sess.token_hash = sms.token_hash AND sess.expires_at > now()
        ) ON sms.shop_id = s.id
        GROUP  BY s.id, s.slug, s.code, s.name, s.status, s.max_devices, s.created_at
        ORDER  BY s.created_at DESC
      `;
      return { shops };
    }
  );

  // POST /api/admin/shops ─────────────────────────────────────────────────────
  app.post<{ Body: { slug: string; name: string; ownerEmail?: string; maxDevices?: number } }>(
    '/api/admin/shops',
    { preHandler: [adminGuard] },
    async (request, reply) => {
      const { slug, name, ownerEmail, maxDevices } = request.body ?? {};
      if (!slug || !name) {
        return reply.code(400).send({ error: 'slug and name are required' });
      }

      const limit = maxDevices !== undefined ? Math.max(1, Math.floor(Number(maxDevices))) : 3;

      const adminUser = request.user!;

      // Resolve owner: if ownerEmail given, look them up; else use the admin.
      let ownerId = adminUser.id;
      if (ownerEmail) {
        const [owner] = await workerPool<{ id: string }[]>`
          SELECT id FROM users WHERE email = ${ownerEmail.toLowerCase()}
        `;
        if (!owner) {
          return reply.code(404).send({ error: `No user found with email ${ownerEmail}` });
        }
        ownerId = owner.id;
      }

      try {
        // auth_create_shop() creates the shop + owner membership atomically.
        const [shopId] = await workerPool<{ authCreateShop: string }[]>`
          SELECT auth_create_shop(${ownerId}::uuid, ${slug.toLowerCase()}, ${name})
        `;

        if (limit !== 3) {
          await workerPool`
            UPDATE shops SET max_devices = ${limit}
            WHERE id = ${shopId.authCreateShop}::uuid
          `;
        }

        return reply.code(201).send({ shopId: shopId.authCreateShop, maxDevices: limit });
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : 'Failed to create shop';
        if (msg.includes('duplicate') || msg.includes('unique')) {
          return reply.code(409).send({ error: `Slug '${slug}' is already taken` });
        }
        throw err;
      }
    }
  );

  // PATCH /api/admin/shops/:id ───────────────────────────────────────────────
  app.patch<{ Params: { id: string }; Body: { maxDevices?: number } }>(
    '/api/admin/shops/:id',
    { preHandler: [adminGuard] },
    async (request, reply) => {
      const { id } = request.params;
      const { maxDevices } = request.body ?? {};

      if (maxDevices === undefined || typeof maxDevices !== 'number' || maxDevices < 1) {
        return reply.code(400).send({ error: 'maxDevices must be an integer >= 1' });
      }

      const limit = Math.floor(maxDevices);

      const [updated] = await workerPool<[{ id: string; maxDevices: number }?]>`
        UPDATE shops
        SET max_devices = ${limit}
        WHERE id = ${id}::uuid
        RETURNING id, max_devices AS "maxDevices"
      `;

      if (!updated) {
        return reply.code(404).send({ error: 'Shop not found' });
      }

      // If new limit is lower than current active sessions, evict the oldest excess
      const active = await workerPool<{ tokenHash: string }[]>`
        SELECT token_hash AS "tokenHash"
        FROM shop_manager_sessions sms
        WHERE sms.shop_id = ${id}::uuid
          AND EXISTS (
            SELECT 1 FROM sessions s WHERE s.token_hash = sms.token_hash AND s.expires_at > now()
          )
        ORDER BY sms.created_at ASC
      `;

      if (active.length > limit) {
        const excess = active.slice(0, active.length - limit).map(a => a.tokenHash);
        await workerPool`DELETE FROM sessions WHERE token_hash = ANY(${excess})`;
      }

      return { ok: true, shopId: updated.id, maxDevices: updated.maxDevices };
    }
  );

  // POST /api/admin/shops/:id/suspend ─────────────────────────────────────────
  app.post<{ Params: { id: string } }>(
    '/api/admin/shops/:id/suspend',
    { preHandler: [adminGuard] },
    async (request, reply) => {
      const { id } = request.params;
      const [row] = await workerPool<{ id: string }[]>`
        UPDATE shops SET status = 'suspended'
        WHERE  id = ${id}::uuid AND status <> 'suspended'
        RETURNING id
      `;
      if (!row) return reply.code(404).send({ error: 'Shop not found or already suspended' });
      return { ok: true };
    }
  );

  // POST /api/admin/shops/:id/activate ────────────────────────────────────────
  app.post<{ Params: { id: string } }>(
    '/api/admin/shops/:id/activate',
    { preHandler: [adminGuard] },
    async (request, reply) => {
      const { id } = request.params;
      const [row] = await workerPool<{ id: string }[]>`
        UPDATE shops SET status = 'active'
        WHERE  id = ${id}::uuid AND status <> 'active'
        RETURNING id
      `;
      if (!row) return reply.code(404).send({ error: 'Shop not found or already active' });
      return { ok: true };
    }
  );

  // GET /api/admin/users ──────────────────────────────────────────────────────
  app.get<{ Querystring: { email?: string } }>(
    '/api/admin/users',
    { preHandler: [adminGuard] },
    async (request) => {
      const { email } = request.query;
      if (email) {
        const users = await workerPool<{ id: string; email: string; name: string }[]>`
          SELECT id, email, name FROM users WHERE email = ${email.toLowerCase()}
        `;
        return { users };
      }
      const users = await workerPool<{ id: string; email: string; name: string; createdAt: Date }[]>`
        SELECT id, email, name, created_at FROM users ORDER BY created_at DESC LIMIT 100
      `;
      return { users };
    }
  );
}
