/**
 * routes/pushRoutes.ts
 *
 * GET    /api/push/vapid-public-key   — returns VAPID public key for frontend subscribe()
 * POST   /api/push/subscribe          — student auth; saves PushSubscription JSON
 * DELETE /api/push/unsubscribe        — student auth; removes by endpoint
 */

import type { FastifyInstance } from 'fastify';
import { withUser }          from '../db.js';
import { sessionGuard }      from '../middleware.js';
import { getVapidPublicKey } from '../push.js';

interface SubscribeBody {
  endpoint: string;
  keys: { p256dh: string; auth: string };
}

export async function pushRoutes(app: FastifyInstance): Promise<void> {

  // GET /api/push/vapid-public-key ────────────────────────────────────────────
  app.get(
    '/api/push/vapid-public-key',
    async () => ({ publicKey: getVapidPublicKey() })
  );

  // POST /api/push/subscribe ──────────────────────────────────────────────────
  app.post<{ Body: SubscribeBody }>(
    '/api/push/subscribe',
    { preHandler: [sessionGuard] },
    async (request, reply) => {
      const user = request.user!;
      const { endpoint, keys } = request.body ?? {};

      if (!endpoint || !keys?.p256dh || !keys?.auth) {
        return reply.code(400).send({ error: 'Invalid subscription object' });
      }

      await withUser(user.id, async (sql) => {
        // Upsert: endpoint is UNIQUE — if same endpoint re-subscribes, refresh it.
        await sql`DELETE FROM push_subscriptions WHERE endpoint = ${endpoint}`;
        await sql`
          INSERT INTO push_subscriptions (user_id, endpoint, p256dh, auth)
          VALUES (${user.id}::uuid, ${endpoint}, ${keys.p256dh}, ${keys.auth})
        `;
      });

      return { ok: true };
    }
  );

  // DELETE /api/push/unsubscribe ──────────────────────────────────────────────
  app.delete<{ Body: { endpoint: string } }>(
    '/api/push/unsubscribe',
    { preHandler: [sessionGuard] },
    async (request) => {
      const user = request.user!;
      const { endpoint } = request.body ?? {};

      if (endpoint) {
        await withUser(user.id, async (sql) => {
          await sql`
            DELETE FROM push_subscriptions
            WHERE  endpoint = ${endpoint} AND user_id = ${user.id}::uuid
          `;
        });
      }

      return { ok: true };
    }
  );
}
